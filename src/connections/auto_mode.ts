import { isRoutableIpv4, normalizeIpv4 } from "../shared";
import type { NetworkStatus, RuntimeConfig } from "../types";
import type { PeerConnections } from "./connections";

const MINUTE = 60_000;
const MIN_UPTIME = 15 * MINUTE;
const COOLDOWN = 30 * MINUTE;
const MIN_MEMORY = 64 * 1024 * 1024;

type Conditions = {
  config: Pick<
    RuntimeConfig,
    "mode" | "nodeMode" | "maxUltrapeerConnections" | "maxLeafConnections"
  >;
  now: number;
  uptime: number;
  host: string;
  reachability: NetworkStatus["reachability"];
  stablePeers: number;
  availableMemory: number;
};

/** Gather current network observations without counting parallel links twice. */
export function roleConditions(
  connections: PeerConnections,
  startedAt: number,
): Conditions {
  const now = connections.now();
  const config = connections.config();
  const host = connections.deps.address.currentAdvertisedHost();
  const stable = new Set<string>();
  for (const peer of connections.peers.values()) {
    const ip = normalizeIpv4(peer.socket.remoteAddress);
    if (
      peer.role === "ultrapeer" &&
      !peer.closingAfterBye &&
      !peer.socket.destroyed &&
      now - peer.connectedAt >= config.peerSeenThresholdSec * 1000 &&
      ip &&
      ip !== host &&
      isRoutableIpv4(ip)
    )
      stable.add(ip);
  }
  return {
    config,
    now,
    uptime: now - startedAt,
    host,
    reachability: connections.connectBack.status(),
    stablePeers: stable.size,
    availableMemory: process.availableMemory(),
  };
}

/** Require stable links for promotion only: changing role renews every handshake. */
export class AutoMode {
  private cooldownUntil = 0;
  private lowMemorySince?: number;

  /** Evaluate on a maintenance tick and record sustained pressure or demotion. */
  select(input: Conditions): RuntimeConfig["nodeMode"] {
    if (input.availableMemory < MIN_MEMORY)
      this.lowMemorySince ??= input.now;
    else this.lowMemorySince = undefined;
    if (input.config.mode !== "auto") return input.config.nodeMode;
    if (!this.reason(input)) return "ultrapeer";
    if (input.config.nodeMode === "ultrapeer")
      this.cooldownUntil = input.now + COOLDOWN;
    return "leaf";
  }

  /** Explain the first unmet requirement without changing the decision. */
  reason(input: Conditions): string | undefined {
    const { config, now, reachability } = input;
    if (config.mode !== "auto") return "manual selection";
    if (now < this.cooldownUntil)
      return `promotion cooldown (${Math.ceil((this.cooldownUntil - now) / 1000)}s remaining)`;
    if (!isRoutableIpv4(input.host))
      return "waiting for a public IPv4 address";
    if (reachability !== "verified")
      return "waiting for public inbound TCP verification";
    return this.capacityReason(input) ?? this.promotionReason(input);
  }

  private capacityReason({
    config,
    now,
    availableMemory,
  }: Conditions): string | undefined {
    if (
      config.maxUltrapeerConnections < 2 ||
      config.maxLeafConnections < 1
    )
      return "insufficient peer slots";
    if (
      availableMemory < MIN_MEMORY &&
      (config.nodeMode === "leaf" ||
        (this.lowMemorySince !== undefined &&
          now - this.lowMemorySince >= MINUTE))
    )
      return "low available memory";
  }

  private promotionReason({
    config,
    uptime,
    stablePeers,
  }: Conditions): string | undefined {
    if (config.nodeMode === "ultrapeer") return;
    if (uptime < MIN_UPTIME)
      return `minimum uptime (${Math.ceil((MIN_UPTIME - uptime) / 1000)}s remaining)`;
    if (stablePeers < 2) return "waiting for two stable ultrapeers";
    return;
  }
}
