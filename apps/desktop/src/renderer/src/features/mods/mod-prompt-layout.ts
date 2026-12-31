/** Whether a pick's button labels are too long for one row of the dialog, so the buttons stack at full width. */
export function stackPickButtons(labels: readonly string[]): boolean {
  return (
    labels.some(label => label.length > 24) ||
    labels.reduce((sum, label) => sum + label.length, 0) > 36
  );
}
