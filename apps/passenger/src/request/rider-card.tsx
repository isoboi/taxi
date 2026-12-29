import { Card, Field, PHONE_LENGTH, PhoneField, Segmented, useMessages } from '@taxi/ui';
import { useState } from 'react';

const MAX_NAME = 50;

/** SEAT-11: едет сам или заказывает другому. */
export function useRider() {
  const [who, setWho] = useState<'me' | 'other'>('me');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  return {
    who,
    setWho,
    name,
    setName,
    phone,
    setPhone,
    ready: who === 'me' || (name.trim() !== '' && phone.length === PHONE_LENGTH),
    /** Для запроса. Едет сам: ничего. */
    rider: who === 'other' ? { name: name.trim(), phone: `+992${phone}` } : undefined,
  };
}

interface RiderCardProps {
  form: ReturnType<typeof useRider>;
  /** Запрос отправлен, ответа ещё нет: менять нельзя. */
  locked: boolean;
}

export function RiderCard({ form, locked }: RiderCardProps) {
  const { seat: t } = useMessages();
  return (
    <Card>
      <Segmented
        label={t.who}
        options={[
          { value: 'me', label: t.me, disabled: locked },
          { value: 'other', label: t.other, disabled: locked },
        ]}
        value={form.who}
        onChange={form.setWho}
      />
      {form.who === 'other' && (
        <>
          <Field
            label={t.name}
            value={form.name}
            onChangeText={form.setName}
            maxLength={MAX_NAME}
            editable={!locked}
            autoComplete="off"
          />
          <PhoneField
            label={t.phone}
            value={form.phone}
            onChange={form.setPhone}
            hint={t.smsHint}
            editable={!locked}
          />
        </>
      )}
    </Card>
  );
}
