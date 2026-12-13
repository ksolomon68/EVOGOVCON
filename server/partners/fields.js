const application = {
  name: 'Organization name',
  type: 'Organization type',
  website: 'Website',
  contact: 'Primary contact',
  title: 'Contact title',
  email: 'Email address',
  phone: 'Phone number',
  area: 'Geographic service area',
  industry: 'Industry focus',
  audience: 'Target audience',
  size: 'Estimated community size',
  category: 'Partnership category',
  collaboration: 'Proposed collaboration',
  objectives: 'Partnership objectives',
  social: 'Social media profiles',
  extra: 'Additional information',
};
const page = {
  slug: 'Page slug',
  headline: 'Hero headline',
  intro: 'Partner introduction',
  copy: 'Supporting copy',
  logo: 'Partner logo URL (authorized only)',
  brand: 'EVOGOVCON logo URL',
  accent: 'Accent color (#003258)',
  video: 'Welcome video URL',
  benefits: 'Benefits',
  features: 'Platform features',
  cta: 'Registration button label',
  events: 'Upcoming events',
  resources: 'Resources',
  faq: 'Frequently asked questions',
  contact: 'Public contact',
  campaign: 'Campaign code',
  offers: 'Promotional offers',
  pilot: 'Pilot enrollment URL',
  state: 'Page visibility',
};
const program = {
  kindProgram: 'Type',
  title: 'Name',
  start: 'Access starts (UTC)',
  end: 'Access ends (UTC)',
  open: 'Enrollment opens',
  close: 'Enrollment closes',
  capacity: 'Participant limit',
  modules: 'Modules / event agenda',
  tasks: 'One task per line · check all to complete',
  milestones: 'Milestones and success measures',
  features: 'Included features and complimentary access rules',
  materials: 'Resources',
  meeting: 'Virtual meeting URL',
  survey: 'Feedback prompt',
  criteria: 'Completion guidance',
  evaluation: 'Private evaluation and final report',
};
const terms = {
  model: 'Partnership model',
  start: 'Effective date',
  end: 'Expiration date',
  fixed: 'Fixed fee USD',
  percent: 'Commission %',
  frequency: 'Frequency',
  eligibility: 'Eligibility and restrictions',
  threshold: 'Payment threshold USD',
  discount: 'Discount code',
  promo: 'Promotional access period',
  licenses: 'Enterprise seats',
  notes: 'License and agreement terms',
};
const types = {
  model: [
    'Complimentary strategic',
    'Reciprocal referral',
    'Affiliate',
    'Revenue sharing',
    'Sponsored',
    'Enterprise licensing',
    'Co-branded membership',
    'Custom negotiated',
  ],
  frequency: ['Once', 'Recurring'],
  licenses: 'number',
  entry: ['Sale', 'Renewal', 'Refund', 'Cancellation'],
  kindProgram: ['Pilot', 'Accelerator', 'Event'],
  start: 'date',
  end: 'date',
  open: 'date',
  close: 'date',
  capacity: 'number',
  meeting: 'url',
  resource: 'url',
  website: 'url',
  email: 'email',
  phone: 'tel',
  size: 'number',
  logo: 'url',
  brand: 'url',
  video: 'url',
  pilot: 'url',
  date: 'date',
  days: 'number',
  password: 'password',
  state: ['Draft', 'Private Preview', 'Published', 'Archived'],
  policy: ['First', 'Last'],
  kind: [
    'Note',
    'Contact',
    'Communication',
    'Meeting',
    'Follow-up',
    'Document',
    'Agreement',
    'Announcement',
    'Support',
    'Pilot',
    'Performance',
  ],
  visibility: ['Internal', 'Partner'],
};
const long = [
  'modules',
  'tasks',
  'milestones',
  'materials',
  'criteria',
  'evaluation',
  'feedback',
  'intro',
  'copy',
  'benefits',
  'features',
  'events',
  'resources',
  'faq',
  'offers',
  'collaboration',
  'objectives',
  'extra',
  'notes',
];
function read(body, fields, required = []) {
  const out = {};
  for (const k of Object.keys(fields)) {
    const v = typeof body[k] === 'string' ? body[k].trim() : '';
    const t = types[k];
    if (
      (required.includes(k) && !v) ||
      v.length > (long.includes(k) ? 4000 : 180) ||
      (v &&
        ((Array.isArray(t) && !t.includes(v)) ||
          (t === 'url' && !/^https:\/\/[^\s]+$/i.test(v)) ||
          (t === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) ||
          (t === 'number' && !/^\d{1,9}$/.test(v)) ||
          (t === 'date' && !/^\d{4}-\d\d-\d\d$/.test(v)) ||
          (k === 'accent' && !/^#[a-f\d]{6}$/i.test(v))))
    )
      throw Object.assign(Error('Check ' + fields[k]), { status: 400 });
    out[k] = v;
  }
  return out;
}
module.exports = { terms, program, application, page, types, long, read };
