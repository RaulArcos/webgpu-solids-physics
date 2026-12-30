/**
 * Collects changes to settings that reload the scene, until the visitor presses the button. It can only be
 * pressed while something is different from what is running. Call when the lists show what will run first.
 */
export function connectApplyButton(
  button: HTMLButtonElement,
  selects: readonly HTMLSelectElement[],
  apply: () => void,
): void {
  const chosen = () => selects.map(({ value }) => value).join();
  let running = chosen();
  const refresh = () => (button.disabled = chosen() === running);
  refresh();
  for (const select of selects) select.addEventListener('change', refresh);
  button.addEventListener('click', () => {
    running = chosen();
    refresh();
    apply();
  });
}
