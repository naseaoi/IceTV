import { permanentRedirect } from 'next/navigation';

import { LIST_PLAZA_ROUTE } from '@/components/channel-nav';

// 片单广场旧地址
export default function ListPlazaRedirect() {
  permanentRedirect(LIST_PLAZA_ROUTE);
}
