import { describe, expect, it } from 'vitest';
import { VoiceWhiteboardManager, MAX_STROKES_PER_CHANNEL } from '../src/realtime/whiteboard';

describe('VoiceWhiteboardManager', () => {
  const channelId = '11111111-1111-1111-1111-111111111111';
  const alice = { id: 'alice-id', name: 'Alice' };
  const bob = { id: 'bob-id', name: 'Bob' };

  it('starts with an empty state for a new channel', () => {
    const mgr = new VoiceWhiteboardManager();
    const state = mgr.getState(channelId);
    expect(state.channelId).toBe(channelId);
    expect(state.backgroundUrl).toBeNull();
    expect(state.strokes).toHaveLength(0);
    expect(state.texts).toHaveLength(0);
  });

  it('adds and retains strokes', () => {
    const mgr = new VoiceWhiteboardManager();
    const state = mgr.applyAction(
      channelId,
      {
        action: 'add_stroke',
        stroke: {
          id: 'stroke-1',
          tool: 'pen',
          color: '#ff0000',
          size: 4,
          points: [
            { x: 10, y: 10 },
            { x: 20, y: 20 },
          ],
        },
      },
      alice,
    );

    expect(state.strokes).toHaveLength(1);
    expect(state.strokes[0]?.id).toBe('stroke-1');
    expect(state.strokes[0]?.tool).toBe('pen');
    expect(state.strokes[0]?.userId).toBe('alice-id');
    expect(state.strokes[0]?.userName).toBe('Alice');
  });

  it('adds, updates, and deletes transparent text boxes', () => {
    const mgr = new VoiceWhiteboardManager();

    // 1. Add text
    let state = mgr.applyAction(
      channelId,
      {
        action: 'add_text',
        text: {
          id: 'text-1',
          x: 100,
          y: 200,
          text: 'Architecture Diagram',
          color: '#ffffff',
          fontSize: 24,
        },
      },
      alice,
    );
    expect(state.texts).toHaveLength(1);
    expect(state.texts[0]?.text).toBe('Architecture Diagram');
    expect(state.texts[0]?.userId).toBe('alice-id');

    // 2. Update text
    state = mgr.applyAction(
      channelId,
      {
        action: 'update_text',
        id: 'text-1',
        text: 'Updated Architecture v2',
        x: 120,
      },
      alice,
    );
    expect(state.texts).toHaveLength(1);
    expect(state.texts[0]?.text).toBe('Updated Architecture v2');
    expect(state.texts[0]?.x).toBe(120);

    // 3. Delete text
    state = mgr.applyAction(
      channelId,
      {
        action: 'delete_text',
        id: 'text-1',
      },
      alice,
    );
    expect(state.texts).toHaveLength(0);
  });

  it('sets and clears background picture', () => {
    const mgr = new VoiceWhiteboardManager();
    const bgUrl = '/api/uploads/background-test.png';

    // Set background
    let state = mgr.applyAction(
      channelId,
      {
        action: 'set_background',
        imageUrl: bgUrl,
      },
      bob,
    );
    expect(state.backgroundUrl).toBe(bgUrl);

    // Add stroke over background
    state = mgr.applyAction(
      channelId,
      {
        action: 'add_stroke',
        stroke: {
          id: 'stroke-bg',
          tool: 'highlighter',
          color: '#ffff00',
          size: 16,
          points: [{ x: 50, y: 50 }],
        },
      },
      bob,
    );
    expect(state.strokes).toHaveLength(1);

    // Clear drawings but keep background
    state = mgr.applyAction(
      channelId,
      {
        action: 'clear',
        keepBackground: true,
      },
      bob,
    );
    expect(state.strokes).toHaveLength(0);
    expect(state.backgroundUrl).toBe(bgUrl);

    // Clear all
    state = mgr.applyAction(
      channelId,
      {
        action: 'clear',
        keepBackground: false,
      },
      bob,
    );
    expect(state.backgroundUrl).toBeNull();
  });

  it('supports user-scoped undo', () => {
    const mgr = new VoiceWhiteboardManager();

    // Alice draws stroke 1
    mgr.applyAction(
      channelId,
      {
        action: 'add_stroke',
        stroke: {
          id: 'alice-stroke-1',
          tool: 'pen',
          color: '#00ff00',
          size: 2,
          points: [{ x: 1, y: 1 }],
        },
      },
      alice,
    );

    // Bob draws stroke 2
    mgr.applyAction(
      channelId,
      {
        action: 'add_stroke',
        stroke: {
          id: 'bob-stroke-1',
          tool: 'pencil',
          color: '#0000ff',
          size: 1,
          points: [{ x: 2, y: 2 }],
        },
      },
      bob,
    );

    // Alice adds a text box
    mgr.applyAction(
      channelId,
      {
        action: 'add_text',
        text: {
          id: 'alice-text-1',
          x: 10,
          y: 10,
          text: 'Hello from Alice',
          color: '#ffffff',
          fontSize: 16,
        },
      },
      alice,
    );

    // Alice triggers undo: her text box should be removed, leaving Alice's stroke and Bob's stroke intact
    let state = mgr.applyAction(channelId, { action: 'undo' }, alice);
    expect(state.texts).toHaveLength(0);
    expect(state.strokes).toHaveLength(2);

    // Alice triggers undo again: Alice's stroke is removed, Bob's stroke remains
    state = mgr.applyAction(channelId, { action: 'undo' }, alice);
    expect(state.strokes).toHaveLength(1);
    expect(state.strokes[0]?.id).toBe('bob-stroke-1');
  });

  it('caps max strokes to prevent unbounded memory growth', () => {
    const mgr = new VoiceWhiteboardManager();
    for (let i = 0; i < MAX_STROKES_PER_CHANNEL + 50; i++) {
      mgr.applyAction(
        channelId,
        {
          action: 'add_stroke',
          stroke: {
            id: `stroke-${i}`,
            tool: 'pen',
            color: '#ffffff',
            size: 2,
            points: [{ x: i, y: i }],
          },
        },
        alice,
      );
    }

    const state = mgr.getState(channelId);
    expect(state.strokes).toHaveLength(MAX_STROKES_PER_CHANNEL);
    expect(state.strokes[state.strokes.length - 1]?.id).toBe(`stroke-${MAX_STROKES_PER_CHANNEL + 49}`);
  });
});
