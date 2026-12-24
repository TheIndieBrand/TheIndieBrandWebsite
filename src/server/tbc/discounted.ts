// also used by the pages, so it can't import anything from the server
export const discounted = (amount: number, percent: number) => Math.max(1, Math.round((amount * (100 - percent)) / 100));
