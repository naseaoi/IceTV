import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { LoginPageClient } from '@/features/auth/LoginPageClient';
import { LoginSessionReload } from '@/features/auth/LoginSessionReload';
import { getServerAuthSession } from '@/lib/auth-session.server';
import { getLinuxDoErrorMessage } from '@/lib/linuxdo-errors';
import { safeLoginRedirect } from '@/lib/login-session.server';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const redirectTarget = safeLoginRedirect(params.redirect);
  const isLinuxDoCallback =
    params.linuxdo === 'invite' ||
    (typeof params.error === 'string' && getLinuxDoErrorMessage(params.error));

  if (!isLinuxDoCallback) {
    const session = await getServerAuthSession(
      (await cookies()).get('auth')?.value,
    );
    if (session.status === 'authenticated') {
      // 只有整页加载才服务端重定向：客户端软导航不刷新根布局，重定向后仍显示游客态。
      // Next 会剥离内部的 rsc 请求头，改用浏览器的 Sec-Fetch-Dest 区分。
      if ((await headers()).get('sec-fetch-dest') === 'document') {
        redirect(redirectTarget);
      }
      return <LoginSessionReload target={redirectTarget} />;
    }
  }

  return <LoginPageClient redirectTarget={redirectTarget} />;
}
