import type {LearnedSkills} from '@n8n-loop/core';
import {type CoreEvent, LOAD_SKILL, WRITE_SKILL} from '@n8n-loop/protocol';

/**
 * The skill's name as listed, from a call's summary (`Loaded skill n8n:create-pr`, `Noted on skill …`): the agent may
 * have named it without its namespace, and its uses and notes belong under the listed name.
 */
function listedName(summary: string): string | undefined {
  return /^.*\bskill (.+)$/.exec(summary)?.[1]?.trim() || undefined;
}

/** How much of what the user asked or said is kept with a use. */
const TASK_CHARS = 2000;
const STEER_CHARS = 500;
/** How many threads' state is held; idle ones beyond it are dropped. */
const KEEP_THREADS = 30;

interface Turn {
  task: string;
  /** Skills loaded this turn, with their version when loaded. */
  loaded: Map<string, Promise<number>>;
  /** Skills the agent noted on or changed this turn. */
  changed: Set<string>;
  /** Calls still running, by id: the skill they name and whether it's a load. */
  calls: Map<string, {name: string; load: boolean}>;
  steer?: string;
}

export interface SkillWatchDeps {
  /** The learned skills of the thread's project, or none (memory off, or the thread is gone). */
  storeFor(threadId: string): LearnedSkills | undefined;
}

/**
 * Records how each use of a skill went, for the daily pass: a skill loaded in a turn that ran to its end without the
 * user stepping in was `used`; one in a turn they redirected, or stopped after the agent started work, was `corrected`,
 * with what they said. Turns that failed or ran out of room say nothing about the skill. Also keeps the turn's request
 * as a real case to check later changes to the skill against. Decided from events alone, without a model call.
 */
export class SkillWatch {
  private readonly turns = new Map<string, Turn>();

  constructor(private readonly deps: SkillWatchDeps) {}

  onEvent(threadId: string, event: CoreEvent): void {
    switch (event.type) {
      case 'turn.started':
        this.turns.delete(threadId);
        this.turns.set(threadId, {
          task: event.text.trim().slice(0, TASK_CHARS),
          loaded: new Map(),
          changed: new Set(),
          calls: new Map(),
        });

        this.evict();
        break;

      case 'turn.steered': {
        const t = this.turns.get(threadId);
        if (t?.loaded.size && !event.intent)
          t.steer = event.text.trim().slice(0, STEER_CHARS);
        break;
      }

      case 'tool.started': {
        const t = this.turns.get(threadId);
        if (!t || (event.tool !== LOAD_SKILL && event.tool !== WRITE_SKILL))
          break;
        const name = (event.input as {name?: unknown} | undefined)?.name;
        if (typeof name !== 'string') break;
        t.calls.set(event.callId, {
          name: name.trim(),
          load: event.tool === LOAD_SKILL,
        });

        break;
      }

      case 'tool.finished': {
        const t = this.turns.get(threadId);
        const call = t?.calls.get(event.callId);
        if (!t || !call) break;
        t.calls.delete(event.callId);
        if (!event.ok) break;
        const name = listedName(event.summary) ?? call.name;

        if (!call.load) t.changed.add(name);
        else if (!t.loaded.has(name)) {
          const store = this.deps.storeFor(threadId);
          if (store)
            t.loaded.set(
              name,
              store.version(name).catch(() => 0),
            );
        }

        break;
      }

      case 'turn.finished': {
        const t = this.turns.get(threadId);
        this.turns.delete(threadId);
        if (!t?.loaded.size) break;
        const corrected =
          !!t.steer || (event.status === 'cancelled' && !event.withdrawn);

        if (!corrected && event.status !== 'completed') break;
        void this.finish(threadId, t, corrected ? 'corrected' : 'used');
        break;
      }
    }
  }

  private async finish(
    threadId: string,
    t: Turn,
    outcome: 'used' | 'corrected',
  ): Promise<void> {
    const store = this.deps.storeFor(threadId);
    if (!store) return;
    const at = Date.now();

    for (const [name, version] of t.loaded) {
      try {
        const loadedVersion = await version;
        await store.logRun(name, {
          at,
          threadId,
          version: loadedVersion,
          outcome,
          ...(t.steer && {steer: t.steer}),
          ...(t.changed.has(name) && {changed: true}),
        });

        if (t.task)
          await store.addEval(name, {
            at,
            threadId,
            task: t.task,
            version: loadedVersion,
            outcome,
            ...(t.steer && {steer: t.steer}),
          });
      } catch (err) {
        console.warn(`[skills] could not record a use of ${name}:`, err);
      }
    }
  }

  private evict(): void {
    let excess = this.turns.size - KEEP_THREADS;

    for (const id of this.turns.keys()) {
      if (excess-- <= 0) break;
      this.turns.delete(id);
    }
  }
}
