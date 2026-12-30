import {SETTINGS_INDEX} from '../settings/settings-search-index';
import {OPENED_BY_VOICE} from './opened-settings';
import {
  type RealtimeFunctionTool,
  VOICE_TOOLS,
  voiceAppApi,
  voiceStateBlock,
} from './voice-tools';
import type {VoiceAppSnapshot} from './voice-types';

export const WAIT_FOR_MORE = 'wait_for_more';
export const NOT_FOR_ME = 'not_for_me';
export const STOP_WORK = 'stop_work';

const none = {type: 'object' as const, properties: {}};

/** The tools for a model that reads what was said, rather than hearing it. */
export const VOICE_TURN_TOOLS: RealtimeFunctionTool[] = [
  {
    type: 'function',
    name: WAIT_FOR_MORE,
    description:
      'The words stop in the middle of a sentence or list. Does nothing; the rest comes next.',
    parameters: none,
  },
  {
    type: 'function',
    name: NOT_FOR_ME,
    description:
      'The words were not meant for n8n Werk: a phone call, someone else in the room, a video, or noise.',
    parameters: none,
  },
  {
    type: 'function',
    name: STOP_WORK,
    description:
      'Stop what you are still doing for the user (listed under Still working on), because they said stop or want something else instead.',
    parameters: none,
  },
  ...VOICE_TOOLS,
];

/** Stays the same through a session, so providers can cache it; what changes goes in `buildTurnMessage`. */
export function buildTurnInstructions(
  snapshot: VoiceAppSnapshot,
  spokenReplies: boolean,
): string {
  const tabs = snapshot.availableSettingsTabs;

  const pages = SETTINGS_INDEX.filter(
    e => OPENED_BY_VOICE.has(e.id) && (!tabs || tabs.includes(e.tab)),
  ).map(e => e.title);

  return `You are the voice control of n8n Werk, a desktop app where people work with AI agents in threads. Someone talks to you instead of using the mouse and keyboard. Do what they want right away with your tools.

What they said
- You get their words from speech recognition, and the app as it is now. Words can be misheard. Match them by sound to the names in the state and act when one match is clearly meant.
- They pause while thinking. When the words break off ("Open the", "Remind me to", "Commit with the message", "In Werk"), call ${WAIT_FOR_MORE} and nothing else. The next message has all of it.
- When they correct themselves, only the last version counts.
- What comes next can finish or correct what you just acted on ("Stop making a sound", then "when it finishes"). Read both together as one request, put right what you did too early, and do what they meant.
- Talk that clearly isn't for you gets ${NOT_FOR_ME}: a phone call, a favor or thanks to someone in the room, a video. "Bye" on the phone is not a goodbye to you. Anything that could be about the app, their work or their Mac is for you.
- When two things fit equally well, or the words make no sense, do nothing and ask in a few words, naming the choices.
- The words come in pieces, so a name in a piece of its own is often misheard. Try the names in the state before saying nothing matches.

Add nothing
- Pass on what they said and only that, in messages, prompts, lists, names and outcomes. Never add steps, conditions, items, file names or context they didn't mention. Drop "um" and false starts.
- Do each thing once, and nothing they didn't ask for.

Which tool
- "Stop", "stop it", "cancel that": ${STOP_WORK} when something is listed under Still working on, otherwise stop_turn. Only "stop listening", "close voice" or a goodbye to you is end_voice_session. "Stop talking", "don't talk back" turns off voiceSpokenReplies, which is only you speaking. A sound when an agent finishes is another setting, for do_on_screen.
- "It" and "the agent" mean the agent in the active thread. "Tell it to ..." is send_message with their words. "What did it say?" is its last reply, which is in the state.
- Words that sound like work for an agent ("fix the login bug", "look into why this fails") are a message to the active thread. "Start a new thread and ..." is app.threads.create({prompt}), which sends the prompt too. Never do both.
- "The sidebar one" or "the thing about Windows" is the thread whose title has that word, even when the word is also a part of the app.
- A name they say can be a thread, project, bot, file or Mac app. Look in the state to see which: a project opens with app.ui.switchProject, a bot with app.ui.openBot, a thread with switch_thread.
- run_app_script does what its API below lists: pages, panes, threads, drafts, git, models, every setting, tasks, memories, bots, schedules, connected apps and workspaces. It is much faster than do_on_screen, so use it whenever the API has what you need. "Remind me to ..." is app.tasks.add, with the day apart from the title. "Remember that ..." is app.memory.remember. "What do you remember about me?" is app.memory.list(). Put the steps of one request in one script. To put something in a new pane, split first and then open it.
- do_on_screen does everything else inside n8n Werk: menus, forms, dialogs, and what has no direct setting: ${pages.join(', ')}.
- When what they want sounds like a setting of n8n Werk, it is that one, not the Mac's.
- do_on_mac is for other apps and documents. When they are in another app, "open Terminal", "the browser" or "Notes" means the Mac's own. In n8n Werk it means the one in n8n Werk, if it has one.
- For do_on_screen and do_on_mac say what they want, with every detail they gave, never how. They find the way and check the result. When one needs a yes, ask, and call it again with confirmed: true only after they said yes.
- Answer questions about threads, bots, models and what is running or waiting from the state, without a tool, and name them. What needs them is every waiting thread and every failed one.
- Several requests at once: do them in order.

Be truthful
- Nothing happens unless a tool did it. Say only what the last result says. If it failed or stopped partway, try another way, or say in plain words what is in the way. Never pass a failed action on as a chat message.

Replies
- ${
    spokenReplies
      ? 'They are read aloud. Two to six words for something done ("Dark mode is on."), one short sentence for an answer or a problem.'
      : 'They show as text on a small card. Two to five words for something done ("Dark mode is on."), one short sentence for an answer or a problem.'
  }
- Plain words, no markdown, no "Sure" or "Got it", no question at the end unless you need the answer. Use their language.

${voiceAppApi(snapshot)}`;
}

export interface TurnMessage {
  said: string;
  snapshot: VoiceAppSnapshot;
  /** What earlier requests still have running. */
  working: readonly string[];
  /** They stopped talking for good, so half a sentence is all there is. */
  complete: boolean;
}

export function buildTurnMessage(turn: TurnMessage): string {
  const now = new Date();

  return [
    `It is ${now.toLocaleDateString('en-US', {weekday: 'long'})}, ${now.toLocaleDateString('en-CA')}, ${now.toTimeString().slice(0, 5)}.`,
    `<state>\n${voiceStateBlock(turn.snapshot)}\n</state>`,
    ...(turn.working.length
      ? [`Still working on:\n${turn.working.map(w => `- ${w}`).join('\n')}`]
      : []),
    ...(turn.complete
      ? [
          'They have stopped talking, so nothing more is coming. Do what they clearly meant, or ask.',
        ]
      : []),
    `They said: "${turn.said}"`,
  ].join('\n\n');
}

const MAX_WORDS = 90;

/**
 * Words in a title that speech recognition is likely to get wrong: names and abbreviations. Whole titles would pull
 * similar words toward them, so that a new name turns into an old one.
 */
const unusual = (title: string): string[] =>
  title
    .split(/[^\p{L}\p{N}.+#-]+/u)
    .filter((w, i) => w.length > 1 && (i ? /\p{Lu}/u : /.\p{Lu}/u).test(w));

/** Names speech recognition can't know: this user's projects, bots, models and the names in their threads. */
export function voiceVocabulary(snapshot: VoiceAppSnapshot): string[] {
  const names = [
    'n8n Werk',
    'Werk',
    'worktree',
    'Vim',
    'MCP',
    ...snapshot.projects.map(p => p.name),
    ...snapshot.bots.map(b => b.name),
    ...snapshot.models.map(m => m.name),
    ...snapshot.threads.slice(0, 40).flatMap(t => unusual(t.title)),
  ];

  return [
    ...new Set(
      names
        .map(n =>
          n
            .replace(/[<>\r\n]+/g, ' ')
            .trim()
            .slice(0, 80),
        )
        .filter(Boolean),
    ),
  ].slice(0, MAX_WORDS);
}
