export interface KeyInfo {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  /** What the key types, if anything. */
  text?: string;
}

const NAMED: Record<string, [key: string, code: string, vk: number, text?: string]> = {
  enter: ["Enter", "Enter", 13, "\r"],
  return: ["Enter", "Enter", 13, "\r"],
  tab: ["Tab", "Tab", 9, "\t"],
  escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  arrowup: ["ArrowUp", "ArrowUp", 38],
  up: ["ArrowUp", "ArrowUp", 38],
  arrowdown: ["ArrowDown", "ArrowDown", 40],
  down: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37],
  left: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39],
  right: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
  space: [" ", "Space", 32, " "],
  " ": [" ", "Space", 32, " "],
};

/** US-layout punctuation: both characters of a key share its code and key code. */
const PUNCTUATION: [chars: string, code: string, vk: number][] = [
  [";:", "Semicolon", 186],
  ["=+", "Equal", 187],
  [",<", "Comma", 188],
  ["-_", "Minus", 189],
  [".>", "Period", 190],
  ["/?", "Slash", 191],
  ["`~", "Backquote", 192],
  ["[{", "BracketLeft", 219],
  ["\\|", "Backslash", 220],
  ["]}", "BracketRight", 221],
  ["'\"", "Quote", 222],
];
const SHIFTED_DIGITS = ")!@#$%^&*(";

export function keyInfo(name: string): KeyInfo {
  const named = NAMED[name.toLowerCase()];
  if (named) {
    const [key, code, vk, text] = named;
    return { key, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) };
  }
  if ([...name].length !== 1) {
    const f = /^F(\d{1,2})$/i.exec(name);
    return {
      key: name,
      code: name,
      windowsVirtualKeyCode: f ? 111 + Number(f[1]) : 0,
    };
  }
  const key = { key: name, text: name };
  if (/[a-z]/i.test(name)) {
    const upper = name.toUpperCase();
    return { ...key, code: `Key${upper}`, windowsVirtualKeyCode: upper.charCodeAt(0) };
  }
  const digit = /\d/.test(name) ? Number(name) : SHIFTED_DIGITS.indexOf(name);
  if (digit >= 0) return { ...key, code: `Digit${digit}`, windowsVirtualKeyCode: 48 + digit };
  const p = PUNCTUATION.find(([chars]) => chars.includes(name));
  return { ...key, code: p?.[1] ?? "", windowsVirtualKeyCode: p?.[2] ?? 0 };
}

const MODIFIERS: Record<string, number> = {
  alt: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};
/** Control and Meta make a chord a command, which types nothing. */
export const COMMAND_MODIFIERS = 2 | 4;

/** "Enter", "a" or a chord such as "Control+a". */
export function parseChord(chord: string): { modifiers: number; key: string } {
  let modifiers = 0;
  let rest = chord;
  for (;;) {
    const at = rest.indexOf("+");
    const mod = at > 0 ? MODIFIERS[rest.slice(0, at).toLowerCase()] : undefined;
    if (mod === undefined || at === rest.length - 1) return { modifiers, key: rest };
    modifiers |= mod;
    rest = rest.slice(at + 1);
  }
}
