import { errorName, workspacePath, type WorkspacePath } from '@markroot/core';
import type { AgentChannelWorkspace, AgentDocumentState } from './agent-channel.js';

export const AGENT_INBOX = workspacePath('.markroot/agent/inbox');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AgentInboxContext {
  readonly kind: 'selection' | 'thread';
  readonly document: string | null;
  readonly selection: AgentDocumentState['selection'] | null;
  readonly threadId: string | null;
}

export interface AgentInboxItem extends AgentInboxContext {
  readonly protocol: 1;
  readonly id: string;
  readonly createdAt: string;
  readonly message: string;
}

/** Files are immutable from send until acknowledgement or withdrawal. */
export class AgentInbox {
  private seen = new Map<string, AgentInboxItem>();
  private pending = Promise.resolve();

  constructor(
    private readonly workspace: AgentChannelWorkspace,
    private readonly now: () => number = Date.now,
  ) {}

  send(context: AgentInboxContext, message: string): Promise<AgentInboxItem> {
    return this.serialize(async () => {
      const id = crypto.randomUUID();
      const { kind, document, selection, threadId } = context;
      const item: AgentInboxItem = {
        protocol: 1,
        id,
        createdAt: new Date(this.now()).toISOString(),
        kind,
        message,
        document,
        selection,
        threadId,
      };
      const path = workspacePath(`${AGENT_INBOX}/${id}.json`);
      const body = `${JSON.stringify(item, null, 2)}\n`;
      if (this.workspace.move) {
        const temporary = workspacePath(`${AGENT_INBOX}/${id}.tmp`);
        try {
          await this.workspace.writeFile(temporary, body);
          await this.workspace.move(temporary, path);
        } catch (error) {
          await this.workspace.remove(temporary).catch(() => undefined);
          throw error;
        }
      } else {
        await this.workspace.writeFile(path, body);
      }
      // Keep track even if the agent handles it before our next directory listing.
      this.seen.set(id, item);
      return item;
    });
  }

  list(): Promise<readonly AgentInboxItem[]> {
    return this.serialize(async () => (await this.read()).items);
  }

  remove(id: string, action: 'acknowledge' | 'withdraw' = 'acknowledge'): Promise<boolean> {
    return this.serialize(async () => {
      if (!UUID.test(id)) return false;
      try {
        await this.workspace.remove(workspacePath(`${AGENT_INBOX}/${id}.json`));
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
      if (action === 'withdraw') this.seen.delete(id);
      return true;
    });
  }

  poll(): Promise<{ items: readonly AgentInboxItem[]; pickedUp: boolean }> {
    return this.serialize(async () => {
      const { ids, items } = await this.read();
      const pickedUp = [...this.seen.keys()].some((id) => !ids.has(id));
      this.seen = new Map(items.map((item) => [item.id, item]));
      return { items, pickedUp };
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    // A poll must not mistake a withdrawal in this tab for an agent acknowledgement.
    const result = this.pending.then(operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async read(): Promise<{ ids: ReadonlySet<string>; items: readonly AgentInboxItem[] }> {
    const entries = await this.workspace.listFiles(AGENT_INBOX).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    const ids = new Set<string>();
    const items: AgentInboxItem[] = [];
    for (const entry of entries) {
      const name = entry.path.slice(AGENT_INBOX.length + 1);
      const id = name.slice(0, -5);
      if (entry.kind !== 'file' || !name.endsWith('.json') || !UUID.test(id)) continue;
      const item = this.seen.get(id) ?? (await this.readItem(entry.path, id));
      ids.add(id);
      if (item) items.push(item);
    }
    items.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
    return { ids, items };
  }

  private async readItem(path: WorkspacePath, id: string): Promise<AgentInboxItem | undefined> {
    let bytes: Uint8Array;
    try {
      bytes = await this.workspace.readBytes(path);
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
    try {
      const item = JSON.parse(new TextDecoder().decode(bytes)) as Partial<AgentInboxItem> | null;
      if (
        item?.protocol === 1 &&
        item.id === id &&
        typeof item.createdAt === 'string' &&
        Number.isFinite(Date.parse(item.createdAt)) &&
        typeof item.message === 'string' &&
        (item.kind === 'selection' || item.kind === 'thread') &&
        (item.document === null || typeof item.document === 'string') &&
        (item.threadId === null || typeof item.threadId === 'string') &&
        (item.selection === null || isSelection(item.selection))
      )
        return item as AgentInboxItem;
    } catch {
      // A file can be visible before its writer finishes. Try it on the next poll.
    }
    return undefined;
  }
}

function isSelection(selection: AgentInboxContext['selection'] | undefined): boolean {
  return (
    typeof selection?.text === 'string' &&
    Number.isInteger(selection.from) &&
    Number.isInteger(selection.to) &&
    Number.isInteger(selection.line) &&
    Number.isInteger(selection.column)
  );
}

function isMissing(error: unknown): boolean {
  return errorName(error) === 'MarkrootError' && (error as { code?: string }).code === 'NOT_FOUND';
}
