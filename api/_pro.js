export const PRO_FEATURES = [
  'premium_templates',
  'custom_accent_color',
  'planning_notes',
  'extended_date_options',
  'extended_retention',
];

export function activeProDetails(value) {
  if (!value?.active) return null;
  return {
    active: true,
    plan: value.plan === 'creator' ? 'creator' : 'invitation',
    features: Array.isArray(value.features) && value.features.length ? value.features : PRO_FEATURES,
    activeUntil: value.activeUntil || '',
  };
}
