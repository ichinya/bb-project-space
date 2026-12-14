interface BbPluginRuntimeGlobal {
  __bbPluginRuntime?: {
    pluginSdkApp?: Record<string, unknown>;
  };
}

/** Soft runtime feature detection so BB 0.52 APIs degrade cleanly on BB 0.51. */
export function hasRuntimeMember(name: string): boolean {
  if (typeof globalThis === 'undefined') return false;
  const app = (globalThis as BbPluginRuntimeGlobal).__bbPluginRuntime?.pluginSdkApp;
  return Boolean(app && app[name] !== undefined);
}
