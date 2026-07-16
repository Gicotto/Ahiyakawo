// Per-module accent color. Same palette + hash as the Home tiles (App.js), so a
// module's view accent matches its tile/sidebar color.
export const MODULE_PALETTE = ['#E8A838', '#3DCF8E', '#6E7AE6', '#56B6C2', '#C678DD', '#E05C6A', '#DB6D5A', '#4DD9CC', '#F0A35E', '#7CC4F0'];

export function colorForKey(seed) {
  let h = 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return MODULE_PALETTE[h % MODULE_PALETTE.length];
}
