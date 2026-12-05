/** UI constants and helpers shared by DOM modules (no browser-only imports). */

/** Visual style per event type (chart markers + events tab). */
export const EVENT_STYLE = {
  news: { color: '#42a5f5', shape: 'circle', position: 'aboveBar', letter: 'N', label: 'News' },
  earnings: { color: '#ffa726', shape: 'square', position: 'aboveBar', letter: 'E', label: 'Wyniki' },
  dividend: { color: '#66bb6a', shape: 'circle', position: 'belowBar', letter: 'D', label: 'Dywidenda' },
  split: { color: '#ab47bc', shape: 'square', position: 'belowBar', letter: 'S', label: 'Split' },
  anomaly: { color: '#ec407a', shape: 'arrowUp', position: 'belowBar', letter: '!', label: 'Anomalia' },
};

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
