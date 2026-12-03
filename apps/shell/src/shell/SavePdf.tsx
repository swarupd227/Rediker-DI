// Save the page as a PDF through the browser's own print dialog. The export is logged first, so
// every file that leaves DI is on record; the print stylesheet drops the navigation and composer.
import { useLocation } from 'react-router';
import { Printer } from 'lucide-react';
import { IconButton, useToast } from '@rdi/ui';
import { useSession } from '../session/SessionProvider.tsx';

export function SavePdfButton() {
  const { api } = useSession();
  const { pathname } = useLocation();
  const toast = useToast();
  const save = async () => {
    try {
      await api.exportLog({ format: 'pdf', title: document.querySelector('#canvas h1')?.textContent ?? 'Page', page: pathname });
    } catch {
      toast.show('The export could not be recorded, so nothing was saved. Try again.');
      return;
    }
    window.print();
  };
  return <IconButton label="Save this page as PDF" icon={<Printer size={18} aria-hidden />} onClick={() => void save()} />;
}
