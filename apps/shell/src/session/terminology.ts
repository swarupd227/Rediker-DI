// "Member" at credit unions, "customer" at banks, "student" at schools (spec 10.11, FE-DS-050).
// Strings that name a person use these terms; full ICU message catalogues arrive with i18n.
import type { InstitutionType } from '@rdi/block-schemas';

export interface Terms {
  person: string;
  persons: string;
  Person: string;
  Persons: string;
  /** Route segment for the 360 view (spec 11.4). */
  personRoute: 'members' | 'customers' | 'students';
}

export function terminology(type: InstitutionType): Terms {
  if (type === 'school') return { person: 'student', persons: 'students', Person: 'Student', Persons: 'Students', personRoute: 'students' };
  return type === 'bank'
    ? { person: 'customer', persons: 'customers', Person: 'Customer', Persons: 'Customers', personRoute: 'customers' }
    : { person: 'member', persons: 'members', Person: 'Member', Persons: 'Members', personRoute: 'members' };
}
