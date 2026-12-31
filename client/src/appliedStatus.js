export const APPLIED_STATUS_OPTIONS = [
  { value: 'pending', label: '未回复', desc: '已投递，还没收到企业回复', chip: 'gray' },
  { value: 'replied', label: '已回复', desc: '企业已回复或已安排面试', chip: 'green' },
  { value: 'rejected', label: '被拒绝', desc: '企业拒绝了我的投递', chip: 'danger' },
  { value: 'declined', label: '已拒绝', desc: '我主动拒绝了这次机会', chip: 'warn' },
];

export function appliedStatusLabel(v) {
  const hit = APPLIED_STATUS_OPTIONS.find(o => o.value === v);
  return hit ? hit.label : '';
}

export function appliedStatusChip(v) {
  const hit = APPLIED_STATUS_OPTIONS.find(o => o.value === v);
  return hit ? hit.chip : 'gray';
}
