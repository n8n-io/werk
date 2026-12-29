import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {Worker} from 'node:worker_threads';

import {lookup, type Reads, type ReplMetrics} from './repl-reads.ts';

const snapshots = new WeakMap<object, string>();

function runtime() {
  const load = createRequire(
    typeof __filename === 'string' ? __filename : import.meta.url,
  );

  // The Node worker imports WASM glue from the real filesystem.
  return pathToFileURL(
    load.resolve('luau-web').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
  ).href;
}

export function luauAvailable(): boolean {
  try {
    return Boolean(runtime());
  } catch {
    return false;
  }
}

// Compile the guest separately. Never interpolate its source into the driver, or
// pass JS callbacks, arrays or objects through luau-web's interop layer.
const driver = String.raw`
local guest, previous = ...
-- Empty arrays and objects are both tables. Keep their origin outside guest data.
local arrays = setmetatable({}, {__mode='k'})

-- Length-prefixed UTF-8 data, not executable Luau, even for file contents.
local function decode(data)
    local pos = 1
    local function take()
        local tag = data:sub(pos,pos)
        pos += 1
        if tag == '-' then return nil end
        if tag == 't' then return true end
        if tag == 'f' then return false end
        local stop = data:find(':',pos,true)
        local n = tonumber(data:sub(pos,stop-1))
        pos = stop+1
        if tag == '{' or tag == '[' then
            local result = {}
            if tag == '[' then arrays[result] = true end
            for i=1,n do
                local key = take()
                result[key] = take()
            end
            return result
        end
        local value = data:sub(pos,pos+n-1)
        pos += n
        if tag == 'n' then return tonumber(value) end
        return value
    end
    return take()
end

local function encode(root)
    local parts, bytes = {}, 0
    local function append(s)
        bytes += #s
        assert(bytes <= 2097152 and #parts < 200000, 'Luau result or state too large')
        table.insert(parts,s)
    end
    local function write(value,depth)
        assert(depth < 48, 'Luau result or state too deep or cyclic')
        local kind = type(value)
        if kind == 'nil' then append('null')
        elseif kind == 'boolean' or kind == 'number' then append(tostring(value))
        elseif kind == 'string' then
            assert(#value <= 2097152 and utf8.len(value), 'Expected bounded UTF-8 string')
            append('"' .. value:gsub('[%z\1-\31"\\]',function(c)
                return string.format('\\u%04x',string.byte(c))
            end) .. '"')
        elseif kind == 'table' then
            local array = #value > 0 or (arrays[value] and next(value) == nil)
            append(array and '[' or '{')
            local count = 0
            for k,v in next,value do
                count += 1
                if count > 1 then append(',') end
                if array then
                    assert(type(k)=='number' and k>=1 and k<=#value and k%1==0,'Expected dense array')
                    write(value[count],depth+1)
                else
                    assert(type(k)=='string','Expected string keys')
                    write(k,depth+1)
                    append(':')
                    write(v,depth+1)
                end
            end
            assert(not array or count==#value,'Expected dense array')
            append(array and ']' or '}')
        else error('Unsupported Luau value: '..kind) end
    end
    write(root,0)
    return table.concat(parts)
end

local function helper(name)
    return function(...)
        local args = table.pack(...)
        assert(args.n<=2,'Too many arguments')
        for i=1,args.n do
            assert(type(args[i])=='string' and #args[i]<=65536,'Expected string arguments')
        end
        return decode(coroutine.yield(name,...))
    end
end
local env = {
    assert=assert,error=error,ipairs=ipairs,next=next,pairs=pairs,pcall=pcall,
    select=select,tonumber=tonumber,tostring=tostring,type=type,typeof=typeof,
    math=math,string=string,table=table,utf8=utf8,bit32=bit32,unpack=unpack,
    read=helper('read'),ls=helper('ls'),grep=helper('grep'),state=decode(previous),
    print=function(...)
        local args = table.pack(...)
        for i=1,args.n do args[i]=tostring(args[i]) end
        coroutine.yield('print',table.concat(args,'\t'):sub(1,16384))
    end,
}
setfenv(guest,env)
local thread = coroutine.create(guest)
return function(...)
    local ok,a,b,c = coroutine.resume(thread,...)
    if not ok then error(tostring(a):sub(1,4096)) end
    if coroutine.status(thread)=='dead' then
        assert(type(env.state)=='table','state must be a table')
        return 'done',encode(a),encode(env.state)
    end
    return a,b,c
end
`;

// An eval worker keeps the optional ESM dependency out of Electron's CJS bundle.
const workerSource = String.raw`
const {parentPort, workerData} = require('node:worker_threads');
// Worker resourceLimits cover V8, not linear memory. luau-web 1.5.1 grows
// its heap through Emscripten's JS resize hook in both WASM builds.
const grow = WebAssembly.Memory.prototype.grow;
WebAssembly.Memory.prototype.grow = function(pages) {
  if (this.buffer.byteLength + pages * 65536 > 64 * 1024 * 1024)
    throw new Error('Luau memory limit exceeded');
  return grow.call(this,pages);
};
function encode(value) {
  if (value == null) return '-';
  if (typeof value === 'boolean') return value ? 't' : 'f';
  if (typeof value === 'object') {
    const entries = Array.isArray(value) ? value.map((v,i)=>[i+1,v]) : Object.entries(value);
    return (Array.isArray(value) ? '[' : '{') + entries.length + ':' + entries.map(([k,v])=>encode(k)+encode(v)).join('');
  }
  const s = String(value);
  return (typeof value === 'number' ? 'n' : 's') + Buffer.byteLength(s) + ':' + s;
}
(async () => {
  const {LuauState} = await import(workerData.runtime);
  const vm = await LuauState.createAsync();
  const init = vm.loadstring(workerData.driver, 'driver', true);
  const guest = vm.loadstring(workerData.code, 'script', true);
  const [resume] = await init(guest, encode(JSON.parse(workerData.previous)));
  parentPort.postMessage({name:'ready'});
  let result = await resume();
  let lookups = 0;
  let printBudget = 16384;
  for (;;) {
    const [name,...args] = result;
    if (name === 'done') {
      JSON.parse(args[1]);
      parentPort.postMessage({name, value:JSON.parse(args[0]), snapshot:args[1]});
      return;
    }
    if (name === 'print') {
      // Keep logs bounded without spending the file lookup allowance.
      if (printBudget <= 0) {
        result = await resume('-');
        continue;
      }
      printBudget -= Math.max(1, args[0].length);
    } else if (++lookups > 256) throw new Error('Too many Luau helper calls');
    parentPort.postMessage({name,args:args.filter(v=>v!=null)});
    const reply = await new Promise(resolve=>parentPort.once('message',resolve));
    if (Buffer.byteLength(JSON.stringify(reply)) > 4 * 1024 * 1024) throw new Error('Luau read exceeds 4 MiB');
    result = await resume(encode(reply));
  }
})().catch(error=>parentPort.postMessage({name:'error',message:String(error).slice(0,4096)}));
`;

export async function runLuau(
  code: string,
  state: object,
  fs: Reads,
  signal: AbortSignal,
  log: (text: string) => void,
  metrics: ReplMetrics = {},
): Promise<unknown> {
  signal.throwIfAborted();
  if (Buffer.byteLength(code) > 256 * 1024)
    throw new Error('Luau script too large');
  const initStart = performance.now();
  metrics.coldStart = true; // Each call starts a new worker and VM.
  const previous = snapshots.get(state);
  const worker = new Worker(workerSource, {
    eval: true,
    execArgv: [],
    env: {},
    stderr: true,
    stdout: true,
    resourceLimits: {maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16},
    workerData: {
      runtime: runtime(),
      driver,
      code,
      previous: previous ?? '{}',
    },
  });

  // Emscripten prints internal diagnostics on allocation failure.
  worker.stderr.resume();
  worker.stdout.resume();
  let remaining = 16384;
  let closed = false;
  let abort: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;

  try {
    return await new Promise<unknown>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, {once: true});
      let budgetMs = 3000;
      let startedAt: number;

      const timeout = () => {
        metrics.deadlineExceeded = true;
        reject(new Error('Luau execution timed out'));
      };

      const resumeTimer = () => {
        startedAt = performance.now();
        timer = setTimeout(timeout, budgetMs);
      };

      resumeTimer();

      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Luau worker stopped')));
      worker.on('message', async ({name, args, message, value, snapshot}) => {
        if (closed) return;

        try {
          signal.throwIfAborted();
          if (name === 'error') throw new Error(message);

          if (name === 'ready') {
            metrics.initMs = Math.round(performance.now() - initStart);
            metrics.stateRestored = previous !== undefined;

            return;
          }

          if (name === 'done') {
            snapshots.set(state, snapshot);
            metrics.stateBytes = Buffer.byteLength(snapshot);
            resolve(value);

            return;
          }

          if (name === 'print') {
            if (remaining > 0) log(args[0].slice(0, remaining));
            remaining -= args[0].length;
            worker.postMessage(null);

            return;
          }

          // A host lookup can wait for user approval. Charge only worker time.
          clearTimeout(timer);
          budgetMs -= performance.now() - startedAt;
          if (budgetMs <= 0) return timeout();

          const result = await lookup(fs, name, args);
          if (closed) return;
          resumeTimer();
          worker.postMessage(result);
        } catch (error) {
          reject(error);
        }
      });
    });
  } finally {
    closed = true;
    clearTimeout(timer);
    if (abort) signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}
