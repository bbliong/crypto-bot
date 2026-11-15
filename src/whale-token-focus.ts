export class WhaleTokenFocus {
  private mint: string | null;

  constructor(initialMint: string | null = null) {
    this.mint = initialMint || null;
  }

  restore(mint: string | null | undefined): void {
    this.mint = typeof mint === 'string' && mint.length > 0 ? mint : null;
  }

  observeBuy(mint: string, isFirstBuy: boolean): boolean {
    if (!mint) return false;
    if (this.mint === null || (isFirstBuy && this.mint !== mint)) {
      this.mint = mint;
      return true;
    }
    return false;
  }

  getMint(): string | null {
    return this.mint;
  }
}

export function mergeFocusedMints(openMints: Iterable<string>, focusMint: string | null): string[] {
  return Array.from(new Set([...openMints, ...(focusMint ? [focusMint] : [])]));
}
