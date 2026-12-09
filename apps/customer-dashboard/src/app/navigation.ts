import {
  BarChart3,
  Bot,
  Building2,
  CalendarDays,
  Contact,
  CreditCard,
  Globe,
  KanbanSquare,
  LayoutDashboard,
  LifeBuoy,
  Megaphone,
  MessageSquare,
  MessagesSquare,
  Phone,
  Plug,
  Receipt,
  Settings,
  Users,
  Workflow,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  /** URL segment under /o/:orgId */
  slug: string;
  label: string;
  icon: LucideIcon;
  /** 'available' items have working pages; 'planned' items show a clearly marked placeholder. */
  status: 'available' | 'planned';
  /** Roadmap phase that delivers the feature (docs/roadmap.md). */
  phase: number;
  description: string;
}

/** The 19 customer dashboard sections, in navigation order. */
export const NAV_ITEMS: NavItem[] = [
  { slug: 'overview', label: 'Overview', icon: LayoutDashboard, status: 'available', phase: 1, description: 'Organization summary.' },
  { slug: 'leads', label: 'Leads', icon: Users, status: 'available', phase: 3, description: 'Capture, qualify, assign and track leads with custom fields, tags, notes, tasks and CSV import/export.' },
  { slug: 'contacts', label: 'Contacts', icon: Contact, status: 'available', phase: 3, description: 'A single contact record across calls, messages and website activity.' },
  { slug: 'pipeline', label: 'Pipeline', icon: KanbanSquare, status: 'available', phase: 3, description: 'Customizable lead stages from New to Converted, with configurable lead scoring.' },
  { slug: 'agents', label: 'AI Agent Studio', icon: Bot, status: 'available', phase: 4, description: 'Build, test, version and publish AI voice agents from industry templates.' },
  { slug: 'campaigns', label: 'Campaigns', icon: Megaphone, status: 'available', phase: 7, description: 'Scheduled calling campaigns with consent checks, calling windows, retries and emergency stop.' },
  { slug: 'calls', label: 'Calls', icon: Phone, status: 'available', phase: 6, description: 'Inbound and outbound AI calls with provider-confirmed status, transcripts and summaries.' },
  { slug: 'conversations', label: 'Conversations', icon: MessagesSquare, status: 'available', phase: 6, description: 'Transcripts, structured extraction and summaries for every conversation.' },
  { slug: 'messages', label: 'Messages', icon: MessageSquare, status: 'available', phase: 8, description: 'WhatsApp Cloud API, SMS and email messaging with templates and opt-outs.' },
  { slug: 'workflows', label: 'Workflows', icon: Workflow, status: 'available', phase: 7, description: 'Trigger → condition → action automations with versioning and execution logs.' },
  { slug: 'appointments', label: 'Appointments', icon: CalendarDays, status: 'available', phase: 7, description: 'Calendars, availability, booking, rescheduling and reminders.' },
  { slug: 'website', label: 'Website Integration', icon: Globe, status: 'available', phase: 9, description: 'Connect existing websites with a universal widget: chatbot, forms and analytics.' },
  { slug: 'integrations', label: 'Integrations', icon: Plug, status: 'available', phase: 5, description: 'Connect your own Sarvam, Exotel, Twilio, Plivo, WhatsApp, Meta and Google accounts.' },
  { slug: 'reports', label: 'Reports', icon: BarChart3, status: 'available', phase: 10, description: 'Campaign, agent, call and lead-source reporting.' },
  { slug: 'team', label: 'Team', icon: Building2, status: 'available', phase: 1, description: 'Members, roles and invitations.' },
  { slug: 'subscription', label: 'Subscription', icon: CreditCard, status: 'available', phase: 2, description: 'Your AI Call Sathi plan, billing cycle, upgrades and renewals.' },
  { slug: 'invoices', label: 'Invoices', icon: Receipt, status: 'available', phase: 2, description: 'AI Call Sathi subscription invoices and payment history.' },
  { slug: 'settings', label: 'Settings', icon: Settings, status: 'available', phase: 1, description: 'Organization, profile, security and audit log.' },
  { slug: 'support', label: 'Support', icon: LifeBuoy, status: 'available', phase: 10, description: 'Support tickets with the AI Call Sathi team.' },
];

export function navItem(slug: string): NavItem | undefined {
  return NAV_ITEMS.find((n) => n.slug === slug);
}
