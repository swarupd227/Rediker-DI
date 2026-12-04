import type { ReactNode } from 'react';
import {
  BookOpenCheck,
  CalendarCheck,
  Contact,
  Gavel,
  GraduationCap,
  HeartPulse,
  Home,
  BookOpen,
  FileBarChart,
  ListChecks,
  MessagesSquare,
  School,
  ScrollText,
  Settings,
  Siren,
} from 'lucide-react';
import type { AppId } from '@rdi/block-schemas';

export interface AppMeta {
  label: string;
  icon: ReactNode;
  path: string;
  group: 'core' | 'modules' | 'admin';
}

const i = (Icon: typeof Home) => <Icon size={18} aria-hidden />;

export const appLabel = (app: string) => APP_META[app]?.label ?? app;

export const APP_META: Record<string, AppMeta> = {
  home: { label: 'Home', icon: i(Home), path: '/home', group: 'core' },
  conversations: { label: 'All tasks', icon: i(MessagesSquare), path: '/c', group: 'core' },
  students: { label: 'Students', icon: i(GraduationCap), path: '/students', group: 'core' },
  dq: { label: 'Data Quality', icon: i(HeartPulse), path: '/dq', group: 'core' },
  todos: { label: 'To-dos', icon: i(ListChecks), path: '/todos', group: 'core' },
  reports: { label: 'Reports', icon: i(FileBarChart), path: '/reports', group: 'core' },
  dictionary: { label: 'Data Dictionary', icon: i(BookOpen), path: '/dictionary', group: 'core' },
  earlywarning: { label: 'Early Warning', icon: i(Siren), path: '/earlywarning', group: 'modules' },
  attendance: { label: 'Attendance', icon: i(CalendarCheck), path: '/attendance', group: 'modules' },
  behavior: { label: 'Behavior', icon: i(Gavel), path: '/behavior', group: 'modules' },
  enrollment: { label: 'Enrollment', icon: i(School), path: '/enrollment', group: 'modules' },
  academics: { label: 'Academics', icon: i(BookOpenCheck), path: '/academics', group: 'modules' },
  contacts: { label: 'Family Contacts', icon: i(Contact), path: '/contacts', group: 'modules' },
  audit: { label: 'Agent Audit Log', icon: i(ScrollText), path: '/audit', group: 'admin' },
  admin: { label: 'AI Settings', icon: i(Settings), path: '/settings/ai', group: 'admin' },
};

export const appFor = (id: AppId) => APP_META[id]!;
