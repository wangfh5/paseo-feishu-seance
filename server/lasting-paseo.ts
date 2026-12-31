import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";

type Handle = PluginServerContext["handle"];

/**
 * Work started by an RPC often outlives the call here. Since Paseo 0.23 an RPC's own `paseo` stops working when its
 * handler returns, so handlers get `server.paseo` instead: new in that release, it lasts as long as the plugin.
 * Older hosts have no `server.paseo` and pass every call the same lasting handle.
 */
export function withLastingPaseo(server: PluginServerContext): PluginServerContext {
  const { paseo } = server as { paseo?: PluginHandlerContext["paseo"] };
  if (!paseo) return server;
  const handle = (contract: object, handler: (input: unknown, context: PluginHandlerContext) => unknown) =>
    // A subscription's `paseo` already lasts until the subscription ends.
    server.handle(contract as never, ("event" in contract ? handler : (input: unknown, context: PluginHandlerContext) => handler(input, { ...context, paseo })) as never);
  return { ...server, handle: handle as Handle };
}
