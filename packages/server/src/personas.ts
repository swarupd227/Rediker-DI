// Demo personas for a K-12 school. Switching is per browser (a cookie); real sign-in (Entra ID or the
// school's Rediker login) replaces this. Purview is the grade levels a person may see.
import type { AppId } from '@rdi/block-schemas';
import type { Persona } from '@rdi/agents';

export interface PersonaDef extends Persona {
  label: string;
  initials: string;
  apps: AppId[];
}

const ALL: AppId[] = ['home', 'conversations', 'students', 'attendance', 'behavior', 'enrollment', 'academics', 'contacts', 'earlywarning', 'dq', 'todos', 'reports', 'dictionary', 'audit', 'admin'];

export const PERSONAS: Record<string, PersonaDef> = {
  it_admin: { id: 'u_it_admin', label: 'DI Administrator', name: 'Kavya Iyer', firstName: 'Kavya', initials: 'KI', title: 'DI Administrator', canViewSql: true, apps: ['home', 'conversations', 'dq', 'audit', 'admin', 'dictionary'] },
  principal: { id: 'u_principal', label: 'Head of School', name: 'Lakshmi Murthy', firstName: 'Lakshmi', initials: 'LM', title: 'Head of School', canViewSql: true, apps: ALL },
  registrar: { id: 'u_registrar', label: 'Registrar', name: 'Daniel Ortiz', firstName: 'Daniel', initials: 'DO', title: 'Registrar', canViewSql: false, apps: ['home', 'conversations', 'students', 'enrollment', 'contacts', 'attendance', 'dq', 'todos', 'reports', 'dictionary'] },
  dean: { id: 'u_dean', label: 'Dean of Students', name: 'Priya Raman', firstName: 'Priya', initials: 'PR', title: 'Dean of Students', canViewSql: false, apps: ['home', 'conversations', 'students', 'behavior', 'attendance', 'earlywarning', 'todos', 'reports', 'dictionary'] },
  hs_counselor: { id: 'u_counselor', label: 'High School Counselor (grades 9-12)', name: 'Marcus Bell', firstName: 'Marcus', initials: 'MB', title: 'High School Counselor', purviewGrades: ['9', '10', '11', '12'], canViewSql: false, apps: ['home', 'conversations', 'students', 'attendance', 'behavior', 'earlywarning', 'todos', 'reports', 'dictionary'] },
  ms_lead: { id: 'u_ms_lead', label: 'Middle School Lead (grades 6-8)', name: 'Anita Desai', firstName: 'Anita', initials: 'AD', title: 'Middle School Lead', purviewGrades: ['6', '7', '8'], canViewSql: false, apps: ['home', 'conversations', 'students', 'attendance', 'behavior', 'earlywarning', 'contacts', 'todos', 'reports', 'dictionary'] },
};

export const DEFAULT_PERSONA = 'principal';
export const isPersona = (p: string | null | undefined): p is keyof typeof PERSONAS => Boolean(p && p in PERSONAS);
