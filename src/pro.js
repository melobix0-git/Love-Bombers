export const PRO_FEATURES = [
  'Two premium invitation themes',
  'Custom accent colors',
  'Planning notes for dress code and special instructions',
  'Up to five suggested date options',
  'Longer invitation retention while Pro is active',
];

export function isActivePro(value) {
  if (!value?.active) return false;
  return !value.activeUntil || new Date(value.activeUntil).getTime() > Date.now();
}
