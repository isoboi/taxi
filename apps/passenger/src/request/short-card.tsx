import { format } from '@taxi/i18n';
import { useErrorText } from '@taxi/mobile';
import { CAR_SEATS, somoni } from '@taxi/shared';
import { Banner, Button, Card, Txt, useMessages } from '@taxi/ui';
import { useState } from 'react';
import type { StageProps } from './parts';

/** SHORT-5: трое могут договориться ехать без четвёртого. */
export function ShortCard({
  request: { short },
  actions,
  isOffline,
}: Pick<StageProps, 'request' | 'actions' | 'isOffline'>) {
  const { request: t } = useMessages();
  const errorText = useErrorText();
  const [problem, setProblem] = useState<string | null>(null);
  if (!short) return null;

  const { hasAgreed, agreedSeats: count } = short;
  const price = somoni(short.price);
  const send = async () => {
    setProblem(null);
    try {
      await actions.agreeShort(!hasAgreed);
    } catch (error) {
      setProblem(errorText(error));
      // четвёртый сел или водитель взял группу: покажем, что стало
      await actions.view.refetch();
    }
  };
  const isAll = count === CAR_SEATS - 1;
  const text = !hasAgreed ? t.shortText : isAll ? t.shortAll : t.shortAgreed;
  return (
    <Card>
      <Txt variant="heading">{t.shortTitle}</Txt>
      {problem && <Banner text={problem} />}
      <Txt>{format(text, { price, count })}</Txt>
      <Button
        variant={hasAgreed ? 'text' : 'secondary'}
        label={hasAgreed ? t.shortUndo : t.shortAgree}
        disabled={isOffline}
        onPress={send}
      />
    </Card>
  );
}
