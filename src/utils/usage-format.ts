export function formatUsd(value: number): string {
  if (value === 0) return "$0.00";
  if (value > 0 && value < 1) {
    return "$" + value.toFixed(4);
  }
  return (
    "$" +
    value.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export function formatLimit(limit: number | null): string {
  if (limit == null) return "无限";
  return formatUsd(limit);
}
