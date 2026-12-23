import {
  allSelector,
  inferDomain,
  parseSelector,
  selectorTokens,
  type Domain,
  type Selector,
} from "./selectors";
import { CommandError, type Token } from "./tokens";

export type ParsedCommand =
  | {
      name:
        | "help"
        | "status"
        | "peers"
        | "blocked"
        | "shares"
        | "queries"
        | "rescan"
        | "save"
        | "quit";
    }
  | { name: "query"; text: string }
  | { name: "browse" | "connect" | "block" | "unblock"; address: string }
  | { name: "ping"; ttl?: number }
  | { name: "sleep"; seconds: number }
  | { name: "monitor"; mode?: "on" | "off" | "all" | "downloads" }
  | { name: "download"; selector: Selector; destination?: string }
  | {
      name:
        | "pause"
        | "resume"
        | "remove"
        | "clear"
        | "results"
        | "downloads"
        | "info"
        | "magnet";
      selector: Selector;
    };
export type CommandDefinition = {
  name: ParsedCommand["name"];
  aliases: string[];
  usage: string;
  description: string;
  form: "none" | "selector" | "text" | "address" | "number" | "monitor";
  domains: Domain[];
  parse: (args: Token[]) => ParsedCommand;
};
function invalid(
  args: Token[],
  message = "missing or empty argument",
): never {
  throw new CommandError({
    message,
    span: { start: args[0]?.start ?? 0, end: args.at(-1)?.end ?? 0 },
    usage: "",
  });
}
function count(args: Token[], min: number, max = min): void {
  if (args.length < min) invalid(args);
  if (args.length > max) invalid(args.slice(max), "too many arguments");
}
function noArgs(
  name: Extract<
    ParsedCommand,
    {
      name:
        | "help"
        | "status"
        | "peers"
        | "blocked"
        | "shares"
        | "queries"
        | "rescan"
        | "save"
        | "quit";
    }
  >["name"],
): (args: Token[]) => ParsedCommand {
  return (args) => {
    count(args, 0);
    return { name };
  };
}
function address(
  name: "browse" | "connect" | "block" | "unblock",
): (args: Token[]) => ParsedCommand {
  return (args) => {
    count(args, 1);
    if (!args[0].value) invalid(args);
    return {
      name,
      address:
        name === "browse" && /^p[1-9]\d*$/i.test(args[0].value)
          ? args[0].value.toLowerCase()
          : args[0].value,
    };
  };
}
function selection(
  name: "pause" | "resume" | "remove" | "results" | "downloads" | "magnet",
  domain: Domain,
  optional = false,
): (args: Token[]) => ParsedCommand {
  return (args) => {
    if (!args.length && optional)
      return { name, selector: allSelector(domain) };
    count(args, 1, Infinity);
    const input = selectorTokens(args);
    count(input.rest, 0);
    return { name, selector: parseSelector(input, domain) };
  };
}
function parseClear(args: Token[]): ParsedCommand {
  if (!args.length)
    return { name: "clear", selector: allSelector("searches") };
  const explicit = args[0].value.toLowerCase();
  const domain =
    explicit === "downloads" || explicit === "searches"
      ? explicit
      : undefined;
  const input = selectorTokens(domain ? args.slice(1) : args);
  if (
    !domain &&
    input.value
      .toLowerCase()
      .split(",")
      .some((v) => v.trim() === "all")
  )
    invalid(
      args,
      'choose "clear searches all" or "clear downloads all".\n  Clearing downloads deletes incomplete files.',
    );
  count(input.rest, 0);
  return {
    name: "clear",
    selector: parseSelector(input, domain ?? inferDomain(input.value)),
  };
}
function parseInfo(args: Token[]): ParsedCommand {
  count(args, 1, Infinity);
  const input = selectorTokens(args);
  count(input.rest, 0);
  const domain = inferDomain(input.value, true);
  if (domain === "searches")
    invalid(
      args,
      "use a result number or download ID, e.g. info 3 or info d1",
    );
  return { name: "info", selector: parseSelector(input, domain, false) };
}
function parseDownload(args: Token[]): ParsedCommand {
  count(args, 1, Infinity);
  const input = selectorTokens(args);
  count(input.rest, 0, 1);
  const destination = input.rest[0]?.value;
  if (destination === "")
    invalid(input.rest, "destination cannot be empty");
  return {
    name: "download",
    selector: parseSelector(input, "results"),
    destination,
  };
}
function parseMonitor(args: Token[]): ParsedCommand {
  count(args, 0, 1);
  const mode = args[0]?.value.toLowerCase();
  if (
    mode === undefined ||
    mode === "on" ||
    mode === "off" ||
    mode === "all" ||
    mode === "downloads"
  )
    return { name: "monitor", mode };
  return invalid(args, "choose on, off, all or downloads");
}
function parsePing(args: Token[]): ParsedCommand {
  count(args, 0, 1);
  if (!args.length) return { name: "ping" };
  const ttl = Number(args[0].value);
  if (!/^[1-9]\d*$/.test(args[0].value) || ttl > 255)
    invalid(args, "TTL must be an integer from 1 to 255");
  return { name: "ping", ttl };
}
function parseSleep(args: Token[]): ParsedCommand {
  count(args, 0, 1);
  const value = args[0]?.value ?? "0";
  const seconds = Number(value);
  if (
    !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ||
    !Number.isFinite(seconds) ||
    seconds * 1000 > 2147483647
  )
    invalid(args, "enter a delay between 0 and 2147483.647 seconds");
  return { name: "sleep", seconds };
}
function definition(
  name: ParsedCommand["name"],
  usage: string,
  description: string,
  form: CommandDefinition["form"],
  parse: CommandDefinition["parse"],
  domains: Domain[] = [],
  aliases: string[] = [],
): CommandDefinition {
  return { name, usage, description, form, parse, domains, aliases };
}
const commandGroups: Record<string, CommandDefinition[]> = {
  "Find files": [
    definition(
      "query",
      "query <words>",
      "Search for files, e.g. search linux iso.",
      "text",
      (args) => {
        const text = args.map((t) => t.value).join(" ");
        if (!text.trim()) invalid(args);
        return { name: "query", text };
      },
      [],
      ["search"],
    ),
    definition(
      "queries",
      "queries",
      "List searches and result counts.",
      "none",
      noArgs("queries"),
    ),
    definition(
      "results",
      "results [search]",
      "Show all matches or one search (results q1).",
      "selector",
      selection("results", "searches", true),
      ["searches"],
    ),
    definition(
      "info",
      "info <number or ID>",
      "Inspect a result (info 3) or a download (info d1).",
      "selector",
      parseInfo,
      ["results", "downloads"],
    ),
    definition(
      "magnet",
      "magnet <number>",
      "Get a link to a result, e.g. magnet 3.",
      "selector",
      selection("magnet", "results"),
      ["results"],
    ),
    definition(
      "clear",
      "clear [ID or status]",
      "Clear searches or remove downloads (see below).",
      "selector",
      parseClear,
      ["searches", "downloads"],
    ),
  ],
  "Manage downloads": [
    definition(
      "download",
      "download <number> [path]",
      "Queue a result, e.g. download 3.",
      "selector",
      parseDownload,
      ["results"],
    ),
    definition(
      "downloads",
      "downloads [ID or status]",
      "Check progress, e.g. downloads active.",
      "selector",
      selection("downloads", "downloads", true),
      ["downloads"],
    ),
    definition(
      "pause",
      "pause <download>",
      "Pause a download and keep the partial file.",
      "selector",
      selection("pause", "downloads"),
      ["downloads"],
    ),
    definition(
      "resume",
      "resume <download>",
      "Continue a download or retry a failed one.",
      "selector",
      selection("resume", "downloads"),
      ["downloads"],
    ),
    definition(
      "remove",
      "remove <download>",
      "Remove from the list. Delete incomplete files.",
      "selector",
      selection("remove", "downloads"),
      ["downloads"],
    ),
  ],
  "Share and connect": [
    definition(
      "shares",
      "shares",
      "List the files you share.",
      "none",
      noArgs("shares"),
    ),
    definition(
      "rescan",
      "rescan",
      "Check your shared folder for changes.",
      "none",
      noArgs("rescan"),
    ),
    definition(
      "peers",
      "peers",
      "List connected peers and their IDs.",
      "none",
      noArgs("peers"),
    ),
    definition(
      "browse",
      "browse <peer>",
      "List files from a peer, e.g. browse p1.",
      "address",
      address("browse"),
    ),
    definition(
      "connect",
      "connect <ip:port>",
      "Connect to a peer and remember its address.",
      "address",
      address("connect"),
    ),
    definition(
      "ping",
      "ping [ttl]",
      "Ask peers to reply. Set the hop limit to 1–255.",
      "number",
      parsePing,
    ),
    definition(
      "block",
      "block <ip>",
      "Disconnect and block an IPv4 address.",
      "address",
      address("block"),
    ),
    definition(
      "blocked",
      "blocked",
      "List blocked addresses.",
      "none",
      noArgs("blocked"),
    ),
    definition(
      "unblock",
      "unblock <ip>",
      "Allow connections to that address again.",
      "address",
      address("unblock"),
    ),
  ],
  Session: [
    definition(
      "status",
      "status",
      "Check connections, sharing and search activity.",
      "none",
      noArgs("status"),
    ),
    definition(
      "monitor",
      "monitor [mode]",
      "Show live activity. Choose on, downloads or off.",
      "monitor",
      parseMonitor,
    ),
    definition(
      "save",
      "save",
      "Save settings and remembered peers.",
      "none",
      noArgs("save"),
    ),
    definition(
      "sleep",
      "sleep [seconds]",
      "Wait before the next command, e.g. sleep 0.5.",
      "number",
      parseSleep,
    ),
    definition(
      "help",
      "help",
      "Show these commands.",
      "none",
      noArgs("help"),
    ),
    definition(
      "quit",
      "quit",
      "Close Gnutonium.",
      "none",
      noArgs("quit"),
      [],
      ["exit"],
    ),
  ],
};
export const COMMANDS = Object.values(commandGroups).flat();

export function findCommand(name: string): CommandDefinition | undefined {
  return COMMANDS.find(
    (command) =>
      command.name === name.toLowerCase() ||
      command.aliases.includes(name.toLowerCase()),
  );
}

function helpRow(label: string, description: string): string {
  return `  ${label.padEnd(26)}${description}`;
}

export function commandHelp(): string {
  const sections = Object.entries(commandGroups).map(
    ([title, commands]) => {
      const rows = commands.map(({ usage, aliases, description }) =>
        helpRow([usage, ...aliases].join(" / "), description),
      );
      return [title, ...rows].join("\n");
    },
  );
  return [
    ...sections,
    [
      "Examples",
      helpRow("download 1,3-5", "Download results 1, 3, 4 and 5."),
      helpRow("results q1,q3", "Show matches for two searches."),
      helpRow("pause d1-d3", "Pause downloads d1 through d3."),
      helpRow("resume paused", "Continue all paused downloads."),
      helpRow("clear", "Close all searches. Downloads keep running."),
      helpRow("clear q1", "Close just search q1."),
      helpRow(
        "clear complete",
        "Clear download history for finished files.",
      ),
    ].join("\n"),
    "Clearing downloads deletes incomplete files. Finished files stay on disk.",
    "Press Tab to complete commands, IDs and statuses.",
  ].join("\n\n");
}
