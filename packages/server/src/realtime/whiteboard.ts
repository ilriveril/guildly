import type {
  VoiceWhiteboardStateDTO,
  WhiteboardActionInput,
  WhiteboardStroke,
  WhiteboardTextBox,
} from '@guildly/shared';

export const MAX_STROKES_PER_CHANNEL = 1000;
export const MAX_TEXTS_PER_CHANNEL = 100;

interface ChannelWhiteboardSession {
  channelId: string;
  backgroundUrl: string | null;
  strokes: (WhiteboardStroke & { _seq?: number })[];
  texts: (WhiteboardTextBox & { _seq?: number })[];
  updatedAt: number;
  seqCounter: number;
}

export class VoiceWhiteboardManager {
  private sessions = new Map<string, ChannelWhiteboardSession>();

  private getOrCreateSession(channelId: string): ChannelWhiteboardSession {
    let session = this.sessions.get(channelId);
    if (!session) {
      session = {
        channelId,
        backgroundUrl: null,
        strokes: [],
        texts: [],
        updatedAt: Date.now(),
        seqCounter: 0,
      };
      this.sessions.set(channelId, session);
    }
    return session;
  }

  private toDTO(session: ChannelWhiteboardSession): VoiceWhiteboardStateDTO {
    return {
      channelId: session.channelId,
      backgroundUrl: session.backgroundUrl,
      strokes: session.strokes.map(({ _seq, ...s }) => s),
      texts: session.texts.map(({ _seq, ...t }) => t),
      updatedAt: session.updatedAt,
    };
  }

  getState(channelId: string): VoiceWhiteboardStateDTO {
    const session = this.getOrCreateSession(channelId);
    return this.toDTO(session);
  }

  getAllStates(): VoiceWhiteboardStateDTO[] {
    return Array.from(this.sessions.values()).map((s) => this.toDTO(s));
  }

  getAllStatesRecord(): Record<string, VoiceWhiteboardStateDTO> {
    const rec: Record<string, VoiceWhiteboardStateDTO> = {};
    for (const [cid, session] of this.sessions.entries()) {
      if (session.backgroundUrl || session.strokes.length > 0 || session.texts.length > 0) {
        rec[cid] = this.toDTO(session);
      }
    }
    return rec;
  }

  clear(): void {
    this.sessions.clear();
  }

  applyAction(
    channelId: string,
    action: WhiteboardActionInput,
    user: { id: string; name: string },
  ): VoiceWhiteboardStateDTO {
    const session = this.getOrCreateSession(channelId);
    session.updatedAt = Date.now();

    switch (action.action) {
      case 'add_stroke': {
        const stroke: WhiteboardStroke & { _seq: number } = {
          id: action.stroke.id,
          tool: action.stroke.tool,
          color: action.stroke.color,
          size: action.stroke.size,
          points: action.stroke.points,
          userId: user.id,
          userName: user.name,
          createdAt: Date.now(),
          _seq: ++session.seqCounter,
        };
        session.strokes.push(stroke);
        if (session.strokes.length > MAX_STROKES_PER_CHANNEL) {
          session.strokes.shift();
        }
        break;
      }

      case 'add_text': {
        const text: WhiteboardTextBox & { _seq: number } = {
          id: action.text.id,
          x: action.text.x,
          y: action.text.y,
          text: action.text.text,
          color: action.text.color,
          fontSize: action.text.fontSize,
          userId: user.id,
          userName: user.name,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          _seq: ++session.seqCounter,
        };
        session.texts.push(text);
        if (session.texts.length > MAX_TEXTS_PER_CHANNEL) {
          session.texts.shift();
        }
        break;
      }

      case 'update_text': {
        const item = session.texts.find((t) => t.id === action.id);
        if (item) {
          item.text = action.text;
          if (typeof action.x === 'number') item.x = action.x;
          if (typeof action.y === 'number') item.y = action.y;
          item.updatedAt = Date.now();
        }
        break;
      }

      case 'delete_text': {
        session.texts = session.texts.filter((t) => t.id !== action.id);
        break;
      }

      case 'set_background': {
        session.backgroundUrl = action.imageUrl;
        break;
      }

      case 'clear': {
        session.strokes = [];
        session.texts = [];
        if (!action.keepBackground) {
          session.backgroundUrl = null;
        }
        break;
      }

      case 'undo': {
        if (action.targetId) {
          // Remove specific stroke or text by targetId
          const strokeIdx = session.strokes.findIndex((s) => s.id === action.targetId);
          if (strokeIdx !== -1) {
            session.strokes.splice(strokeIdx, 1);
            break;
          }
          session.texts = session.texts.filter((t) => t.id !== action.targetId);
          break;
        }

        // Find the user's most recent stroke or text item
        let lastUserStrokeIdx = -1;
        for (let i = session.strokes.length - 1; i >= 0; i--) {
          const s = session.strokes[i];
          if (s && s.userId === user.id) {
            lastUserStrokeIdx = i;
            break;
          }
        }

        let lastUserTextIdx = -1;
        for (let i = session.texts.length - 1; i >= 0; i--) {
          const t = session.texts[i];
          if (t && t.userId === user.id) {
            lastUserTextIdx = i;
            break;
          }
        }

        if (lastUserStrokeIdx !== -1 && lastUserTextIdx !== -1) {
          const strokeSeq = session.strokes[lastUserStrokeIdx]?._seq ?? 0;
          const textSeq = session.texts[lastUserTextIdx]?._seq ?? 0;
          if (strokeSeq >= textSeq) {
            session.strokes.splice(lastUserStrokeIdx, 1);
          } else {
            session.texts.splice(lastUserTextIdx, 1);
          }
        } else if (lastUserStrokeIdx !== -1) {
          session.strokes.splice(lastUserStrokeIdx, 1);
        } else if (lastUserTextIdx !== -1) {
          session.texts.splice(lastUserTextIdx, 1);
        } else if (session.strokes.length > 0) {
          // Fallback to popping latest stroke
          session.strokes.pop();
        } else if (session.texts.length > 0) {
          session.texts.pop();
        }
        break;
      }

      case 'sync_request': {
        // Return existing state without modifications
        break;
      }
    }

    return this.toDTO(session);
  }
}
