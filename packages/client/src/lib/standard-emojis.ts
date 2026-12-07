export interface StandardEmojiEntry {
  emoji: string;
  name: string;
  keywords: readonly string[];
  category: StandardEmojiCategoryId;
}

export type StandardEmojiCategoryId =
  | 'smileys'
  | 'gestures'
  | 'hearts'
  | 'animals'
  | 'food'
  | 'activities'
  | 'objects'
  | 'symbols';

export interface StandardEmojiCategory {
  id: StandardEmojiCategoryId;
  label: string;
  icon: string;
}

export const STANDARD_EMOJI_CATEGORIES: readonly StandardEmojiCategory[] = [
  { id: 'smileys', label: 'Smileys & Emotion', icon: '😀' },
  { id: 'gestures', label: 'People & Gestures', icon: '👋' },
  { id: 'hearts', label: 'Hearts & Sparkles', icon: '❤️' },
  { id: 'animals', label: 'Animals & Nature', icon: '🦊' },
  { id: 'food', label: 'Food & Drink', icon: '🍕' },
  { id: 'activities', label: 'Activities & Gaming', icon: '🎮' },
  { id: 'objects', label: 'Objects & Tech', icon: '💻' },
  { id: 'symbols', label: 'Symbols & Status', icon: '✅' },
] as const;

export const STANDARD_EMOJIS: readonly StandardEmojiEntry[] = [
  // Smileys & Emotion
  { emoji: '😀', name: 'grinning', keywords: ['smile', 'happy', 'joy'], category: 'smileys' },
  { emoji: '😃', name: 'smiley', keywords: ['happy', 'smile'], category: 'smileys' },
  { emoji: '😄', name: 'smile', keywords: ['happy', 'laugh'], category: 'smileys' },
  { emoji: '😁', name: 'grin', keywords: ['happy', 'teeth'], category: 'smileys' },
  { emoji: '😆', name: 'laughing', keywords: ['lol', 'haha', 'xd'], category: 'smileys' },
  { emoji: '😅', name: 'sweat_smile', keywords: ['nervous', 'phew', 'relief'], category: 'smileys' },
  { emoji: '🤣', name: 'rofl', keywords: ['lol', 'lmao', 'laugh'], category: 'smileys' },
  { emoji: '😂', name: 'joy', keywords: ['lol', 'tears', 'laugh'], category: 'smileys' },
  { emoji: '🙂', name: 'slightly_smiling_face', keywords: ['smile', 'ok'], category: 'smileys' },
  { emoji: '🙃', name: 'upside_down', keywords: ['sarcasm', 'silly'], category: 'smileys' },
  { emoji: '😉', name: 'wink', keywords: ['flirt', 'joke'], category: 'smileys' },
  { emoji: '😊', name: 'blush', keywords: ['happy', 'warm'], category: 'smileys' },
  { emoji: '😇', name: 'innocent', keywords: ['angel', 'halo'], category: 'smileys' },
  { emoji: '🥰', name: 'smiling_face_with_hearts', keywords: ['love', 'adore'], category: 'smileys' },
  { emoji: '😍', name: 'heart_eyes', keywords: ['love', 'crush'], category: 'smileys' },
  { emoji: '🤩', name: 'star_struck', keywords: ['wow', 'amazed', 'stars'], category: 'smileys' },
  { emoji: '😘', name: 'kissing_heart', keywords: ['kiss', 'love'], category: 'smileys' },
  { emoji: '😋', name: 'yum', keywords: ['delicious', 'food'], category: 'smileys' },
  { emoji: '😜', name: 'stuck_out_tongue_winking_eye', keywords: ['playful', 'silly'], category: 'smileys' },
  { emoji: '🤪', name: 'zany_face', keywords: ['crazy', 'goofy'], category: 'smileys' },
  { emoji: '🤨', name: 'raised_eyebrow', keywords: ['skeptical', 'sus'], category: 'smileys' },
  { emoji: '🧐', name: 'monocle', keywords: ['inspect', 'curious', 'hmm'], category: 'smileys' },
  { emoji: '🤓', name: 'nerd', keywords: ['geek', 'glasses', 'smart'], category: 'smileys' },
  { emoji: '😎', name: 'sunglasses', keywords: ['cool', 'chill'], category: 'smileys' },
  { emoji: '🥳', name: 'partying_face', keywords: ['party', 'celebrate', 'birthday'], category: 'smileys' },
  { emoji: '😏', name: 'smirk', keywords: ['smug', 'sly'], category: 'smileys' },
  { emoji: '😒', name: 'unamused', keywords: ['meh', 'bored'], category: 'smileys' },
  { emoji: '🙄', name: 'roll_eyes', keywords: ['eyeroll', 'whatever'], category: 'smileys' },
  { emoji: '😬', name: 'grimacing', keywords: ['awkward', 'yikes'], category: 'smileys' },
  { emoji: '😮‍💨', name: 'exhaling', keywords: ['sigh', 'relief'], category: 'smileys' },
  { emoji: '😌', name: 'relieved', keywords: ['calm', 'peaceful'], category: 'smileys' },
  { emoji: '😔', name: 'pensive', keywords: ['sad', 'sorry'], category: 'smileys' },
  { emoji: '😴', name: 'sleeping', keywords: ['zzz', 'tired', 'sleep'], category: 'smileys' },
  { emoji: '🤤', name: 'drooling', keywords: ['hungry', 'want'], category: 'smileys' },
  { emoji: '🤢', name: 'nauseated', keywords: ['sick', 'gross'], category: 'smileys' },
  { emoji: '🥵', name: 'hot_face', keywords: ['heat', 'sweat'], category: 'smileys' },
  { emoji: '🥶', name: 'cold_face', keywords: ['freezing', 'ice'], category: 'smileys' },
  { emoji: '🤯', name: 'exploding_head', keywords: ['mindblown', 'shock'], category: 'smileys' },
  { emoji: '🤠', name: 'cowboy', keywords: ['yeehaw', 'hat'], category: 'smileys' },
  { emoji: '🥺', name: 'pleading_face', keywords: ['please', 'puppy', 'cute'], category: 'smileys' },
  { emoji: '🥹', name: 'holding_back_tears', keywords: ['touched', 'proud', 'emotional'], category: 'smileys' },
  { emoji: '😢', name: 'cry', keywords: ['sad', 'tear'], category: 'smileys' },
  { emoji: '😭', name: 'sob', keywords: ['crying', 'sad', 'bawl'], category: 'smileys' },
  { emoji: '😱', name: 'scream', keywords: ['omg', 'shock', 'fear'], category: 'smileys' },
  { emoji: '😳', name: 'flushed', keywords: ['embarrassed', 'shy'], category: 'smileys' },
  { emoji: '🤔', name: 'thinking', keywords: ['hmm', 'wonder', 'think'], category: 'smileys' },
  { emoji: '🫡', name: 'saluting_face', keywords: ['salute', 'respect', 'roger'], category: 'smileys' },
  { emoji: '🫣', name: 'peeking_eye', keywords: ['peek', 'nervous'], category: 'smileys' },
  { emoji: '🫠', name: 'melting_face', keywords: ['melt', 'awkward', 'hot'], category: 'smileys' },
  { emoji: '🤫', name: 'shushing', keywords: ['quiet', 'secret', 'shh'], category: 'smileys' },
  { emoji: '🤭', name: 'hand_over_mouth', keywords: ['oops', 'giggle'], category: 'smileys' },
  { emoji: '😡', name: 'rage', keywords: ['angry', 'mad'], category: 'smileys' },
  { emoji: '🤬', name: 'cursing', keywords: ['angry', 'swear'], category: 'smileys' },
  { emoji: '💀', name: 'skull', keywords: ['dead', 'lmao', 'rip'], category: 'smileys' },
  { emoji: '🤡', name: 'clown', keywords: ['silly', 'fool'], category: 'smileys' },
  { emoji: '👻', name: 'ghost', keywords: ['spooky', 'halloween'], category: 'smileys' },
  { emoji: '👽', name: 'alien', keywords: ['ufo', 'space'], category: 'smileys' },
  { emoji: '🤖', name: 'robot', keywords: ['bot', 'ai'], category: 'smileys' },
  { emoji: '💩', name: 'poop', keywords: ['crap', 'funny'], category: 'smileys' },

  // People & Gestures
  { emoji: '👋', name: 'wave', keywords: ['hello', 'hi', 'bye'], category: 'gestures' },
  { emoji: '🤚', name: 'raised_back_of_hand', keywords: ['stop', 'hand'], category: 'gestures' },
  { emoji: '👌', name: 'ok_hand', keywords: ['nice', 'perfect', 'good'], category: 'gestures' },
  { emoji: '🤌', name: 'pinched_fingers', keywords: ['chefs_kiss', 'italian'], category: 'gestures' },
  { emoji: '✌️', name: 'v', keywords: ['peace', 'victory'], category: 'gestures' },
  { emoji: '🤞', name: 'crossed_fingers', keywords: ['luck', 'hope'], category: 'gestures' },
  { emoji: '🤘', name: 'metal', keywords: ['rock', 'horns'], category: 'gestures' },
  { emoji: '🤙', name: 'call_me', keywords: ['shaka', 'hang_loose'], category: 'gestures' },
  { emoji: '👈', name: 'point_left', keywords: ['left', 'arrow'], category: 'gestures' },
  { emoji: '👉', name: 'point_right', keywords: ['right', 'arrow'], category: 'gestures' },
  { emoji: '👆', name: 'point_up', keywords: ['up', 'above'], category: 'gestures' },
  { emoji: '👇', name: 'point_down', keywords: ['down', 'below'], category: 'gestures' },
  { emoji: '👍', name: 'thumbsup', keywords: ['yes', 'ok', 'like', '+1', 'approve'], category: 'gestures' },
  { emoji: '👎', name: 'thumbsdown', keywords: ['no', 'dislike', '-1'], category: 'gestures' },
  { emoji: '✊', name: 'fist', keywords: ['power', 'solidarity'], category: 'gestures' },
  { emoji: '👊', name: 'punch', keywords: ['fistbump', 'bro'], category: 'gestures' },
  { emoji: '👏', name: 'clap', keywords: ['applause', 'bravo', 'gg'], category: 'gestures' },
  { emoji: '🙌', name: 'raised_hands', keywords: ['hooray', 'celebrate', 'yay'], category: 'gestures' },
  { emoji: '🫶', name: 'heart_hands', keywords: ['love', 'appreciate'], category: 'gestures' },
  { emoji: '🤝', name: 'handshake', keywords: ['deal', 'agree', 'partner'], category: 'gestures' },
  { emoji: '🙏', name: 'pray', keywords: ['please', 'thanks', 'thankyou'], category: 'gestures' },
  { emoji: '💪', name: 'muscle', keywords: ['strong', 'flex', 'gym'], category: 'gestures' },
  { emoji: '👀', name: 'eyes', keywords: ['look', 'watch', 'curious', 'see'], category: 'gestures' },
  { emoji: '🧠', name: 'brain', keywords: ['smart', 'big_brain', 'think'], category: 'gestures' },
  { emoji: '🤦', name: 'facepalm', keywords: ['smh', 'doh'], category: 'gestures' },
  { emoji: '🤷', name: 'shrug', keywords: ['idk', 'dunno', 'whatever'], category: 'gestures' },

  // Hearts & Sparkles
  { emoji: '❤️', name: 'heart', keywords: ['love', 'red_heart'], category: 'hearts' },
  { emoji: '🧡', name: 'orange_heart', keywords: ['love'], category: 'hearts' },
  { emoji: '💛', name: 'yellow_heart', keywords: ['love'], category: 'hearts' },
  { emoji: '💚', name: 'green_heart', keywords: ['love'], category: 'hearts' },
  { emoji: '💙', name: 'blue_heart', keywords: ['love'], category: 'hearts' },
  { emoji: '💜', name: 'purple_heart', keywords: ['love'], category: 'hearts' },
  { emoji: '🖤', name: 'black_heart', keywords: ['love', 'dark'], category: 'hearts' },
  { emoji: '🤍', name: 'white_heart', keywords: ['love', 'pure'], category: 'hearts' },
  { emoji: '💔', name: 'broken_heart', keywords: ['sad', 'heartbreak'], category: 'hearts' },
  { emoji: '❤️‍🔥', name: 'heart_on_fire', keywords: ['passion', 'love', 'fire'], category: 'hearts' },
  { emoji: '💯', name: '100', keywords: ['perfect', 'facts', 'true'], category: 'hearts' },
  { emoji: '💥', name: 'boom', keywords: ['explosion', 'bang'], category: 'hearts' },
  { emoji: '💫', name: 'dizzy', keywords: ['star', 'sparkle'], category: 'hearts' },
  { emoji: '✨', name: 'sparkles', keywords: ['magic', 'shine', 'new'], category: 'hearts' },
  { emoji: '🔥', name: 'fire', keywords: ['lit', 'hot', 'flame'], category: 'hearts' },
  { emoji: '⚡', name: 'zap', keywords: ['lightning', 'fast', 'electric'], category: 'hearts' },
  { emoji: '🌟', name: 'star2', keywords: ['glow', 'awesome'], category: 'hearts' },
  { emoji: '⭐', name: 'star', keywords: ['favorite', 'rating'], category: 'hearts' },

  // Animals & Nature
  { emoji: '🐶', name: 'dog', keywords: ['puppy', 'pet'], category: 'animals' },
  { emoji: '🐱', name: 'cat', keywords: ['kitty', 'pet'], category: 'animals' },
  { emoji: '🦊', name: 'fox', keywords: ['animal', 'clever'], category: 'animals' },
  { emoji: '🐻', name: 'bear', keywords: ['animal'], category: 'animals' },
  { emoji: '🐼', name: 'panda', keywords: ['animal'], category: 'animals' },
  { emoji: '🐸', name: 'frog', keywords: ['pepe', 'ribbit'], category: 'animals' },
  { emoji: '🐧', name: 'penguin', keywords: ['linux', 'bird'], category: 'animals' },
  { emoji: '🦉', name: 'owl', keywords: ['night', 'wise'], category: 'animals' },
  { emoji: '🦅', name: 'eagle', keywords: ['bird'], category: 'animals' },
  { emoji: '🦆', name: 'duck', keywords: ['quack', 'bird'], category: 'animals' },
  { emoji: '🐝', name: 'bee', keywords: ['buzz', 'honey'], category: 'animals' },
  { emoji: '🦋', name: 'butterfly', keywords: ['insect', 'pretty'], category: 'animals' },
  { emoji: '🐙', name: 'octopus', keywords: ['sea', 'ocean'], category: 'animals' },
  { emoji: '🦈', name: 'shark', keywords: ['ocean', 'jaws'], category: 'animals' },
  { emoji: '🐉', name: 'dragon', keywords: ['fantasy', 'guild'], category: 'animals' },
  { emoji: '🦄', name: 'unicorn', keywords: ['magic', 'rare'], category: 'animals' },
  { emoji: '🌱', name: 'seedling', keywords: ['plant', 'grow'], category: 'animals' },
  { emoji: '🌲', name: 'evergreen_tree', keywords: ['forest', 'nature'], category: 'animals' },
  { emoji: '🌸', name: 'cherry_blossom', keywords: ['flower', 'spring'], category: 'animals' },
  { emoji: '🌈', name: 'rainbow', keywords: ['color', 'pride'], category: 'animals' },
  { emoji: '☀️', name: 'sunny', keywords: ['sun', 'weather'], category: 'animals' },
  { emoji: '🌙', name: 'crescent_moon', keywords: ['night', 'moon'], category: 'animals' },

  // Food & Drink
  { emoji: '🍕', name: 'pizza', keywords: ['food', 'slice'], category: 'food' },
  { emoji: '🍔', name: 'hamburger', keywords: ['burger', 'food'], category: 'food' },
  { emoji: '🍟', name: 'fries', keywords: ['food', 'fastfood'], category: 'food' },
  { emoji: '🌮', name: 'taco', keywords: ['food', 'mexican'], category: 'food' },
  { emoji: '🍜', name: 'ramen', keywords: ['noodles', 'soup'], category: 'food' },
  { emoji: '🍣', name: 'sushi', keywords: ['japanese', 'food'], category: 'food' },
  { emoji: '🍩', name: 'doughnut', keywords: ['donut', 'sweet'], category: 'food' },
  { emoji: '🍪', name: 'cookie', keywords: ['snack', 'sweet'], category: 'food' },
  { emoji: '🎂', name: 'birthday', keywords: ['cake', 'party'], category: 'food' },
  { emoji: '🍿', name: 'popcorn', keywords: ['movie', 'drama'], category: 'food' },
  { emoji: '☕', name: 'coffee', keywords: ['cafe', 'morning', 'java'], category: 'food' },
  { emoji: '🍵', name: 'tea', keywords: ['matcha', 'drink'], category: 'food' },
  { emoji: '🍺', name: 'beer', keywords: ['cheers', 'drink'], category: 'food' },
  { emoji: '🍻', name: 'beers', keywords: ['cheers', 'party'], category: 'food' },
  { emoji: '🥂', name: 'champagne_glass', keywords: ['cheers', 'toast'], category: 'food' },
  { emoji: '🧋', name: 'boba', keywords: ['bubble_tea', 'drink'], category: 'food' },

  // Activities & Gaming
  { emoji: '🎉', name: 'tada', keywords: ['party', 'congrats', 'celebrate'], category: 'activities' },
  { emoji: '🎊', name: 'confetti_ball', keywords: ['party', 'celebrate'], category: 'activities' },
  { emoji: '🎈', name: 'balloon', keywords: ['party', 'birthday'], category: 'activities' },
  { emoji: '🏆', name: 'trophy', keywords: ['win', 'champion', 'award'], category: 'activities' },
  { emoji: '🥇', name: 'first_place', keywords: ['gold', 'win'], category: 'activities' },
  { emoji: '🎯', name: 'dart', keywords: ['bullseye', 'target', 'goal'], category: 'activities' },
  { emoji: '🎮', name: 'video_game', keywords: ['gaming', 'controller', 'play'], category: 'activities' },
  { emoji: '🕹️', name: 'joystick', keywords: ['arcade', 'gaming'], category: 'activities' },
  { emoji: '🎲', name: 'game_die', keywords: ['dice', 'dnd', 'roll'], category: 'activities' },
  { emoji: '♟️', name: 'chess_pawn', keywords: ['chess', 'strategy'], category: 'activities' },
  { emoji: '🎵', name: 'musical_note', keywords: ['music', 'song'], category: 'activities' },
  { emoji: '🎶', name: 'notes', keywords: ['music', 'vibe'], category: 'activities' },
  { emoji: '🎧', name: 'headphones', keywords: ['music', 'audio', 'voice'], category: 'activities' },
  { emoji: '🎤', name: 'microphone', keywords: ['sing', 'voice', 'podcast'], category: 'activities' },
  { emoji: '🎬', name: 'clapper', keywords: ['movie', 'film', 'video'], category: 'activities' },
  { emoji: '🎨', name: 'art', keywords: ['paint', 'design', 'draw'], category: 'activities' },
  { emoji: '🚀', name: 'rocket', keywords: ['launch', 'ship', 'fast', 'space'], category: 'activities' },
  { emoji: '⚔️', name: 'crossed_swords', keywords: ['battle', 'pvp', 'guild'], category: 'activities' },
  { emoji: '🛡️', name: 'shield', keywords: ['defense', 'protect', 'guild'], category: 'activities' },
  { emoji: '👑', name: 'crown', keywords: ['king', 'queen', 'owner', 'admin'], category: 'activities' },

  // Objects & Tech
  { emoji: '💻', name: 'computer', keywords: ['laptop', 'code', 'dev'], category: 'objects' },
  { emoji: '🖥️', name: 'desktop', keywords: ['pc', 'monitor'], category: 'objects' },
  { emoji: '⌨️', name: 'keyboard', keywords: ['type', 'code'], category: 'objects' },
  { emoji: '📱', name: 'iphone', keywords: ['phone', 'mobile'], category: 'objects' },
  { emoji: '🔧', name: 'wrench', keywords: ['fix', 'tool', 'settings'], category: 'objects' },
  { emoji: '⚙️', name: 'gear', keywords: ['settings', 'config'], category: 'objects' },
  { emoji: '🐛', name: 'bug', keywords: ['issue', 'glitch', 'debug'], category: 'objects' },
  { emoji: '🔒', name: 'lock', keywords: ['secure', 'private'], category: 'objects' },
  { emoji: '🔑', name: 'key', keywords: ['access', 'password'], category: 'objects' },
  { emoji: '💡', name: 'bulb', keywords: ['idea', 'tip', 'bright'], category: 'objects' },
  { emoji: '📌', name: 'pushpin', keywords: ['pin', 'important'], category: 'objects' },
  { emoji: '📎', name: 'paperclip', keywords: ['attach', 'file'], category: 'objects' },
  { emoji: '📝', name: 'memo', keywords: ['note', 'write', 'doc'], category: 'objects' },
  { emoji: '📚', name: 'books', keywords: ['read', 'docs', 'study'], category: 'objects' },
  { emoji: '🔔', name: 'bell', keywords: ['notify', 'alert'], category: 'objects' },
  { emoji: '📢', name: 'loudspeaker', keywords: ['announce', 'news'], category: 'objects' },
  { emoji: '🎁', name: 'gift', keywords: ['present', 'reward'], category: 'objects' },
  { emoji: '💰', name: 'moneybag', keywords: ['cash', 'rich'], category: 'objects' },
  { emoji: '💎', name: 'gem', keywords: ['diamond', 'rare'], category: 'objects' },
  { emoji: '⏰', name: 'alarm_clock', keywords: ['time', 'wake'], category: 'objects' },

  // Symbols & Status
  { emoji: '✅', name: 'white_check_mark', keywords: ['check', 'done', 'yes', 'ok'], category: 'symbols' },
  { emoji: '❌', name: 'x', keywords: ['no', 'wrong', 'cancel', 'error'], category: 'symbols' },
  { emoji: '⚠️', name: 'warning', keywords: ['alert', 'caution'], category: 'symbols' },
  { emoji: '❓', name: 'question', keywords: ['what', 'help'], category: 'symbols' },
  { emoji: '❗', name: 'exclamation', keywords: ['important', 'wow'], category: 'symbols' },
  { emoji: '💬', name: 'speech_balloon', keywords: ['chat', 'talk'], category: 'symbols' },
  { emoji: '💭', name: 'thought_balloon', keywords: ['think', 'idea'], category: 'symbols' },
  { emoji: '➕', name: 'plus', keywords: ['add', 'more'], category: 'symbols' },
  { emoji: '➖', name: 'minus', keywords: ['remove', 'less'], category: 'symbols' },
  { emoji: '🔄', name: 'arrows_counterclockwise', keywords: ['refresh', 'sync', 'loop'], category: 'symbols' },
  { emoji: '🟢', name: 'green_circle', keywords: ['online', 'go'], category: 'symbols' },
  { emoji: '🟡', name: 'yellow_circle', keywords: ['idle', 'wait'], category: 'symbols' },
  { emoji: '🔴', name: 'red_circle', keywords: ['dnd', 'stop', 'live'], category: 'symbols' },
  { emoji: '🟣', name: 'purple_circle', keywords: ['status'], category: 'symbols' },
  { emoji: '🔵', name: 'blue_circle', keywords: ['status'], category: 'symbols' },
  { emoji: '🏳️', name: 'white_flag', keywords: ['surrender', 'gg'], category: 'symbols' },
  { emoji: '🚩', name: 'triangular_flag_on_post', keywords: ['red_flag', 'alert'], category: 'symbols' },
] as const;

const RECENT_EMOJIS_KEY = 'guildly:recent-emojis:v1';
const MAX_RECENT = 24;

/**
 * Stored recent items are either raw unicode emojis (e.g. "🔥") or custom emoji keys ("custom:<uuid>").
 */
export function getRecentEmojis(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_EMOJIS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

export function recordRecentEmoji(key: string): string[] {
  const current = getRecentEmojis().filter((item) => item !== key);
  const next = [key, ...current].slice(0, MAX_RECENT);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota failures
    }
  }
  return next;
}

export function searchStandardEmojis(query: string, limit = 30): StandardEmojiEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return STANDARD_EMOJIS.slice(0, limit);
  const startsWith: StandardEmojiEntry[] = [];
  const contains: StandardEmojiEntry[] = [];
  for (const entry of STANDARD_EMOJIS) {
    if (entry.name.startsWith(q)) {
      startsWith.push(entry);
    } else if (
      entry.name.includes(q) ||
      entry.keywords.some((kw) => kw.includes(q)) ||
      entry.emoji === q
    ) {
      contains.push(entry);
    }
    if (startsWith.length + contains.length >= limit * 2) break;
  }
  return [...startsWith, ...contains].slice(0, limit);
}
