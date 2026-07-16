import { HEX } from './theme';

// xterm.js requires raw hex — CSS vars are not supported here.
export const XTERM_THEME = {
  background:    HEX.bg,
  foreground:    HEX.text,
  cursor:        HEX.accent,
  cursorAccent:  HEX.bg,
  black:         HEX.surface,
  red:           HEX.rose,
  green:         HEX.green,
  yellow:        HEX.amber,
  blue:          HEX.soft,
  magenta:       HEX.navyHi,
  cyan:          HEX.accent,
  white:         HEX.text,
  brightBlack:   HEX.dim,
  brightRed:     HEX.rose,
  brightGreen:   HEX.green,
  brightYellow:  HEX.amber,
  brightBlue:    HEX.soft,
  brightMagenta: HEX.navyHi,
  brightCyan:    HEX.soft,
  brightWhite:   HEX.text,
};
