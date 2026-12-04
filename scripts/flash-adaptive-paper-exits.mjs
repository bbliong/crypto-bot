export const ADAPTIVE_PAPER_CONFIRM_MS = 2500;
export const ADAPTIVE_PAPER_HARD_SL = -25;
export const SAME_NAME_PAPER_TP = 25;

export function adaptivePaperStopDecision(first, second, softStop) {
  if (second !== undefined) {
    if (second.noLiquidity && first.noLiquidity) return 'NO_ROUTE';
    if (second.pnlPercent != null && second.pnlPercent <= ADAPTIVE_PAPER_HARD_SL) return 'HARD_STOP';
    if (second.pnlPercent != null && second.pnlPercent > softStop) return 'RECOVERED';
    if (first.pnlPercent != null && second.pnlPercent != null && second.pnlPercent <= softStop) return 'CONFIRMED';
    return 'UNCONFIRMED';
  }
  if (first.pnlPercent != null && first.pnlPercent <= ADAPTIVE_PAPER_HARD_SL) return 'HARD_STOP';
  if (first.pnlPercent != null && first.pnlPercent > softStop) return 'RECOVERED';
  return 'WAIT';
}
