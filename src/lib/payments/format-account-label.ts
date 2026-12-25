export function formatAccountLabel(accountId: string | null): string {
  if (!accountId) return "Account pending";

  if (accountId.length < 4) {
    return "Connected account";
  }

  return `Account •••• ${accountId.slice(-4)}`;
}
