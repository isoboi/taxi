import { format } from '@taxi/i18n';
import { profileSchema } from '@taxi/shared';
import { Button, Card, Header, Screen, Txt, useMessages } from '@taxi/ui';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useApi, useSession } from './app-provider';

interface SignedInScreenProps {
  onSignOut?: () => void;
  children?: ReactNode;
}

/** Временно: у пассажира это «Профиль» до T-603. */
export function SignedInScreen({ onSignOut, children }: SignedInScreenProps) {
  const api = useApi();
  const session = useSession();
  const { login: t } = useMessages();
  // заодно узнаём, что вход закрыли на сервере
  useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const user = await api.call(profileSchema, 'GET', '/me');
      await api.setUser(user);
      return user;
    },
  });
  if (session.status !== 'user') return null;
  return (
    <Screen
      header={
        <Header
          title={format(t.hello, { name: session.user.name })}
          subtitle={session.user.phone}
        />
      }
    >
      <Card>
        <Txt>{t.signedIn}</Txt>
        <Button
          variant="secondary"
          label={t.signOut}
          onPress={() => {
            onSignOut?.();
            return api.signOut();
          }}
        />
      </Card>
      {children}
    </Screen>
  );
}
