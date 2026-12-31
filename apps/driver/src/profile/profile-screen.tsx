import type { Language } from '@taxi/i18n';
import { useApi, useErrorText, useLanguage, useSession } from '@taxi/mobile';
import { NotificationsCard } from '@taxi/mobile/push';
import { profileSchema } from '@taxi/shared';
import { Banner, Button, Card, Header, Row, Screen, Segmented, Txt, useMessages } from '@taxi/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useDriver } from '../documents/use-driver';
import { GroupNoticesCard } from './group-notices';
import { SignOut } from './sign-out';

/** Пока только нужное сейчас. Рейтинг, QR, правила и удаление аккаунта добавит T-609. */
export function ProfileScreen() {
  const { gallery, documents, ride } = useMessages();
  const api = useApi();
  const router = useRouter();
  const session = useSession();
  const errorText = useErrorText();
  const { language, chooseLanguage } = useLanguage();
  const [failure, setFailure] = useState<unknown>(null);
  const driver = useDriver().view.data;
  const vehicle = driver?.vehicle;
  if (session.status !== 'user') return null;

  const choose = async (next: Language) => {
    setFailure(null);
    chooseLanguage(next);
    try {
      // по языку в профиле приходят SMS и уведомления
      await api.setUser(await api.call(profileSchema, 'PATCH', '/me', { language: next }));
    } catch (error) {
      setFailure(error);
    }
  };
  return (
    <Screen
      header={<Header title={session.user.name} subtitle={session.user.phone} />}
      banner={failure ? <Banner text={errorText(failure)} /> : undefined}
    >
      <Card>
        {vehicle && (
          <>
            <Row label={documents.model} value={`${vehicle.model}, ${vehicle.color}`} />
            <Row label={documents.plate} value={vehicle.plate} />
          </>
        )}
        <Button variant="secondary" label={ride.papers} onPress={() => router.push('/documents')} />
      </Card>
      <Card>
        <Txt variant="label" color="muted">
          {gallery.language}
        </Txt>
        <Segmented<Language>
          label={gallery.language}
          options={[
            { value: 'ru', label: 'Русский' },
            { value: 'tg', label: 'Тоҷикӣ' },
          ]}
          value={language}
          onChange={(next) => void choose(next)}
        />
      </Card>
      <NotificationsCard />
      {/* до одобрения группы закрыты (DRV-1) */}
      {driver?.status === 'approved' && <GroupNoticesCard />}
      <SignOut />
    </Screen>
  );
}
