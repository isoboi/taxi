import { format } from '@taxi/i18n';
import { profileSchema } from '@taxi/shared';
import { Button, Card, Header, Screen, Txt, useMessages } from '@taxi/ui';
import { useQuery } from '@tanstack/react-query';
import { useApi, useSession } from './app-provider';

/** Временно: у пассажира это «Профиль» до T-603, у водителя первый экран до T-107. */
export function SignedInScreen() {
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
        <Button variant="secondary" label={t.signOut} onPress={() => api.signOut()} />
      </Card>
    </Screen>
  );
}
