import { TYPE } from "../const";
import { isRoutableIpv4, normalizeIpv4 } from "../shared";
import {
  connectBackPort,
  connectBackRequest,
  supportedMessages,
  supportsConnectBack,
} from "../wire/connect_back";
import type { PeerConnections } from "./connections";
import type { PeerConnection as Peer } from "./types";

const MINUTE = 60_000;
const CALLBACK_WINDOW = 30_000;
const VERIFY_INTERVAL = 10 * MINUTE;
const EVIDENCE_LIFETIME = 60 * MINUTE;
const BLANK_GUID = Buffer.alloc(16);

type Pending = { host: string; until: number };

/** Tracks recent public TCP evidence for one endpoint. No state survives restart. */
export class TcpReachability {
  private endpoint?: string;
  private pending?: Pending;
  private verifiedAt?: number;
  private misses = 0;
  private retryAt = 0;
  private previousHost?: string;

  /** Invalidate both outstanding probes and past evidence on address changes. */
  sync(endpoint: string): void {
    if (this.endpoint === endpoint) return;
    this.endpoint = endpoint;
    this.pending = undefined;
    this.verifiedAt = undefined;
    this.misses = 0;
    this.retryAt = 0;
  }

  /** A connected public peer or a matching short callback proves ingress. */
  inbound(host: string, now: number, callback = false): boolean {
    if (!isRoutableIpv4(host)) return false;
    if (
      callback &&
      (this.pending?.host !== host || this.pending.until <= now)
    )
      return false;
    this.pending = undefined;
    this.verifiedAt = now;
    this.misses = 0;
    this.retryAt = now + VERIFY_INTERVAL;
    return true;
  }

  /** Pick at most one test peer, rotating away from the previous IP. */
  request(hosts: string[], now: number): string | undefined {
    if (this.pending && now >= this.pending.until) {
      this.pending = undefined;
      this.misses++;
    }
    if (this.pending || now < this.retryAt) return;
    const host = hosts.find((h) => h !== this.previousHost) ?? hosts[0];
    if (!host) return;
    this.previousHost = host;
    this.pending = { host, until: now + CALLBACK_WINDOW };
    this.retryAt = now + 2 * MINUTE;
    return host;
  }

  /** Silence cannot distinguish a firewall from an unavailable helper. */
  status(now: number): "verified" | "checking" | "unknown" {
    if (
      this.verifiedAt !== undefined &&
      now - this.verifiedAt < EVIDENCE_LIFETIME &&
      this.misses < 3
    )
      return "verified";
    return this.pending && now < this.pending.until
      ? "checking"
      : "unknown";
  }
}

/** Handles direct vendor messages and bounded test connections. */
export class ConnectBack {
  private readonly evidence = new TcpReachability();
  private readonly helpers = new WeakSet<Peer>();
  private readonly answered = new Map<string, number>();

  /** Use the owning connection service's socket registry, clock and transport. */
  constructor(private readonly connections: PeerConnections) {}

  private sync() {
    const { address, config } = this.connections.deps;
    const host = address.currentAdvertisedHost();
    const port = address.currentAdvertisedPort();
    const { listenHost, listenPort, blockedIps } = config();
    this.evidence.sync(`${host}:${port}/${listenHost}:${listenPort}`);
    return { host, port, blockedIps };
  }

  /** Only a public socket source distinct from our address is evidence. */
  private remote(
    remoteAddress: string | undefined,
    local = this.sync(),
  ): string | undefined {
    const host = normalizeIpv4(remoteAddress);
    if (
      host &&
      isRoutableIpv4(host) &&
      host !== local.host &&
      !local.blockedIps.includes(host)
    )
      return host;
  }

  /** Account for fully negotiated inbound peers and exchange capabilities. */
  attached(peer: Peer): void {
    if (!peer.outbound) this.inbound(peer.socket.remoteAddress, false);
    if (peer.capabilities.headers["vendor-message"])
      this.send(peer, supportedMessages());
  }

  /** Consume a callback only from the expected socket address within its window. */
  inbound(address: string | undefined, callback: boolean): boolean {
    const host = this.remote(address);
    return (
      !!host &&
      this.evidence.inbound(host, this.connections.now(), callback)
    );
  }

  /** Return fresh evidence for the currently advertised endpoint. */
  status() {
    this.sync();
    return this.evidence.status(this.connections.now());
  }

  /** Renew evidence using peers that explicitly advertise BEAR/7v1. */
  poll(): void {
    const local = this.sync();
    const candidates = new Map<string, Peer>();
    for (const peer of this.connections.peers.values()) {
      if (
        !this.helpers.has(peer) ||
        peer.closingAfterBye ||
        peer.socket.destroyed
      )
        continue;
      const host = this.remote(peer.socket.remoteAddress, local);
      if (host) candidates.set(host, peer);
    }
    const host = this.evidence.request(
      [...candidates.keys()],
      this.connections.now(),
    );
    const peer = host && candidates.get(host);
    if (peer) this.send(peer, connectBackRequest(local.port));
  }

  private send(peer: Peer, payload: Buffer): void {
    this.connections.sendToPeer(
      peer,
      TYPE.VENDOR,
      BLANK_GUID,
      1,
      0,
      payload,
    );
  }

  /** Vendor requests are link-local. Never dial an IP supplied in a message. */
  receive(peer: Peer, payload: Buffer): void {
    if (this.connections.stopped || peer.closingAfterBye) return;
    if (supportsConnectBack(payload)) {
      this.helpers.add(peer);
      return;
    }
    const port = connectBackPort(payload);
    if (!port || !this.permittedPort(peer, port)) return;
    const host = this.remote(peer.socket.remoteAddress);
    if (!host) return;
    this.answer(host, port);
  }

  private permittedPort(peer: Peer, port: number): boolean {
    // GTK omits Listen-IP in its server response. In that case the port
    // we actually dialed is already known to serve Gnutella.
    const known =
      peer.capabilities.listenIp?.port ??
      (peer.outbound ? peer.socket.remotePort : undefined);
    return port >= 1024 && port === known;
  }

  private answer(host: string, port: number): void {
    const now = this.connections.now();
    for (const [ip, until] of this.answered)
      if (now >= until) this.answered.delete(ip);
    if (this.answered.has(host) || this.answered.size >= 16) return;
    this.answered.set(host, now + MINUTE);
    try {
      const socket = this.connections.createConnection({ host, port });
      socket.on("error", () => socket.destroy());
      socket.once("connect", () => socket.end("\n\n"));
      const scheduler = this.connections.deps.scheduler;
      const timer = scheduler.setTimeout(() => socket.destroy(), 5000);
      socket.once("close", () => scheduler.clearTimeout(timer));
    } catch {
      // A failed test must not tear down the existing peer connection.
    }
  }
}
