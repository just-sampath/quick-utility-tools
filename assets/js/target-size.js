export function bindTargetSize(onChange = () => {}) {
  const input = document.getElementById("targetInput");
  const units = [...document.querySelectorAll('input[name="targetUnit"]')];
  const picks = [...document.querySelectorAll("#sizePicks [data-size]")];
  const unit = () => Number(units.find((u) => u.checked).value);
  const bytes = () => {
    const n = Number(input.value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n * unit()) : 0;
  };
  const mark = () => {
    const b = bytes();
    for (const p of picks) p.setAttribute("aria-pressed", String(Number(p.dataset.size) * Number(p.dataset.unit) === b));
  };
  const sync = () => {
    mark();
    onChange();
  };
  for (const p of picks) {
    p.addEventListener("click", () => {
      input.value = p.dataset.size;
      for (const u of units) u.checked = u.value === p.dataset.unit;
      sync();
    });
  }
  input.addEventListener("input", sync);
  for (const u of units) u.addEventListener("change", sync);
  mark();
  return {
    bytes,
    label() {
      const n = Number(input.value);
      return `${Number.isFinite(n) ? +n.toFixed(2) : input.value} ${unit() === 1000 ? "KB" : "MB"}`;
    },
  };
}
