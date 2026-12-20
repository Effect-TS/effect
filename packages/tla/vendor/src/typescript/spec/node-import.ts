export const NODE_IMPORT = `(function (hostLoad, hostDependencies, hostStatus, hostError, hostInstantiate, hostHasAsyncGraph, hostEvaluate, hostEvaluateSync, hostNamespace, hostFailure, hostUntrace, hostExplain) {
  "use strict";
  // Node's primordials: the built-ins as the realm first has them, which the program's code can't
  // replace.
  const uncurryThis = Function.prototype.bind.bind(Function.prototype.call);
  const SafeMap = Map;
  const MapPrototypeGet = uncurryThis(Map.prototype.get);
  const MapPrototypeSet = uncurryThis(Map.prototype.set);
  const ArrayPrototypeMap = uncurryThis(Array.prototype.map);
  const ObjectDefineProperty = Object.defineProperty;
  const SafeError = Error;
  const SafeTypeError = TypeError;
  const kIsNodeError = Symbol('kIsNodeError');
  // getMessage for a message that a function makes, which hostFailure gives with the url that
  // the function sets as its own property (setOwnProperty of lib/internal/util.js), if any.
  const getMessage = (key, args, self) => {
    if (args[1] !== undefined) {
      ObjectDefineProperty(self, 'url', {
        __proto__: null,
        configurable: true,
        enumerable: true,
        value: args[1],
        writable: true,
      });
    }
    return args[0];
  };
  const makeNodeErrorWithCode = (Base, key) => {
      class NodeError extends Base {
        code = key;

        constructor(...args) {
          super();
          ObjectDefineProperty(this, 'message', {
            __proto__: null,
            value: getMessage(key, args, this),
            enumerable: false,
            writable: true,
            configurable: true,
          });
        }

        // This is a workaround for wpt tests that expect that the error
        // constructor has a \`name\` property of the base class.
        get ['constructor']() {
          return Base;
        }

        get [kIsNodeError]() {
          return true;
        }

        toString() {
          return \`\${this.name} [\${key}]: \${this.message}\`;
        }
      }
      return NodeError;
  };
  // Each code's class, made once, as Node makes them.
  const nodeErrors = new SafeMap();
  const getNodeError = (failure) => {
    const key = failure[1];
    if (MapPrototypeGet(nodeErrors, key) === undefined) {
      MapPrototypeSet(nodeErrors, key, makeNodeErrorWithCode(failure[0] === 'TypeError' ? SafeTypeError : SafeError, key));
    }
    const NodeError = MapPrototypeGet(nodeErrors, key);
    return hostUntrace(new NodeError(failure[2], failure[3]));
  };
  const loadCache = new SafeMap();
  // ModuleLoader's getOrCreateModuleJob, which on the main thread resolves and links its graph
  // synchronously, as a ModuleJobSync.
  const getOrCreateModuleJob = (module) => {
    const cached = MapPrototypeGet(loadCache, module);
    if (cached !== undefined) return cached;
    const job = { module, linked: undefined, evaluationPromise: undefined };
    MapPrototypeSet(loadCache, module, job);
    job.linked = ArrayPrototypeMap(hostDependencies(module), getOrCreateModuleJob);
    return job;
  };
  const run = async (job) => {
    const status = hostStatus(job.module);
    // If the module was previously required and errored, reject from import() again.
    if (status === 'errored') {
      throw hostError(job.module);
    }
    if (status === 'evaluated') {
      // Already evaluated (e.g. previously require()'d and now import()'d again).
      if (job.evaluationPromise) {
        await job.evaluationPromise;
      }
      return { module: job.module };
    }
    if (status === 'uninstantiated') {
      hostInstantiate(job.module);
    }
    if (hostHasAsyncGraph(job.module)) {
      // Has top-level \`await\`: fall back to async evaluation
      job.evaluationPromise = hostEvaluate(job.module);
      await job.evaluationPromise;
      job.evaluationPromise = undefined;
      return { module: job.module };
    }
    // No top-level \`await\`: evaluate synchronously
    try {
      hostEvaluateSync(job.module);
    } catch (evaluateError) {
      hostExplain(evaluateError, job.module);
      throw evaluateError;
    }
    return { module: job.module };
  };
  // ModuleLoader's import, an async method whose body is onImport.tracePromise's function, which
  // the channel calls itself where nothing subscribes to it.
  const loaderImport = async (specifier, referrer, type) => tracedImport(specifier, referrer, type);
  const tracedImport = async (specifier, referrer, type) => {
    let moduleJob;
    try {
      const failure = hostFailure(referrer, specifier);
      if (failure !== undefined) throw getNodeError(failure);
      moduleJob = await getOrCreateModuleJob(hostLoad(referrer, specifier, type));
    } catch (e) {
      throw e;
    }
    const { module } = await run(moduleJob);
    return hostNamespace(module);
  };
  return async function importModuleDynamicallyCallback(specifier, referrer, type) {
    return loaderImport(specifier, referrer, type);
  };
})`;
