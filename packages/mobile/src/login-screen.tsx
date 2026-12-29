import { format, type Language } from '@taxi/i18n';
import {
  profileSchema,
  type RequestCode,
  requestCodeResultSchema,
  verifyCodeResultSchema,
} from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  CodeField,
  Countdown,
  Field,
  formatPhone,
  Header,
  PhoneField,
  Screen,
  Segmented,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useEffect, useRef, useState } from 'react';
import { BackHandler, Linking } from 'react-native';
import { ApiFailure } from './api';
import { useApi, useConfig, useLanguage } from './app-provider';
import { LegalLinks } from './legal';
import { useErrorText } from './load';

const PHONE_LENGTH = 9;
const CODE_LENGTH = 4;
const NAME_MAX = 50;

/** name: код верный, но человек новый (REG-1). У знакомого номера имя не спрашиваем. */
type Step = 'phone' | 'code' | 'name';

export function LoginScreen() {
  const api = useApi();
  const config = useConfig();
  const { language, languageChosen, chooseLanguage } = useLanguage();
  const { login: t, errors, gallery } = useMessages();
  const errorText = useErrorText();

  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string>();
  const [waitUntil, setWaitUntil] = useState<Date | null>(null);
  const [checking, setChecking] = useState(false);
  // код уходит сам после четвёртой цифры, а кнопку могли нажать в тот же миг
  const busy = useRef(false);

  const clear = () => {
    setProblem(null);
    setCodeError(undefined);
  };
  const toPhone = () => {
    clear();
    setCode('');
    setStep('phone');
  };

  useEffect(() => {
    if (step === 'phone') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      toPhone();
      return true;
    });
    return () => listener.remove();
  }, [step]);

  const wait = (seconds: number) => setWaitUntil(new Date(Date.now() + seconds * 1000));

  const fail = (error: unknown) => {
    if (!(error instanceof ApiFailure)) throw error;
    if (error.code === 'RATE_LIMITED' && typeof error.details.retryAfterSec === 'number')
      wait(error.details.retryAfterSec);
    setProblem(errorText(error));
  };

  const requestCode = async (channel: RequestCode['channel']) => {
    clear();
    try {
      const body: RequestCode = { phone: `+992${phone}`, channel, language };
      const answer = await api.open(requestCodeResultSchema, 'POST', '/auth/code', body);
      wait(answer.resendAfterSec);
      setCode('');
      setStep('code');
    } catch (error) {
      if (channel === 'sms' && error instanceof ApiFailure && error.code === 'OTP_NOT_SENT')
        setProblem(t.smsNotSent);
      else fail(error);
    }
  };

  const verify = async (value: string) => {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    clear();
    try {
      const result = await api.open(verifyCodeResultSchema, 'POST', '/auth/verify', {
        phone: `+992${phone}`,
        code: value,
        name: name.trim() || undefined,
        language,
        app: api.options.app,
      });
      await api.signIn(result);
      // человек выбрал язык сам: в профиле мог остаться прежний, а по нему приходят SMS
      if (languageChosen && result.user.language !== language)
        await api
          .call(profileSchema, 'PATCH', '/me', { language })
          .then((user) => api.setUser(user))
          .catch(() => undefined);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.code === 'VALIDATION' && step === 'code') setStep('name');
      else if (error.code === 'OTP_INVALID' || error.code === 'OTP_EXPIRED') {
        const left = error.details.attemptsLeft;
        setCode('');
        setStep('code');
        setCodeError(
          error.code === 'OTP_EXPIRED'
            ? errors.OTP_EXPIRED
            : typeof left !== 'number'
              ? errors.OTP_INVALID
              : left > 0
                ? format(t.attemptsLeft, { count: left })
                : t.noAttempts,
        );
      } else fail(error);
    } finally {
      busy.current = false;
      setChecking(false);
    }
  };

  const phoneReady = phone.length === PHONE_LENGTH;
  const dispatcher = config.data?.dispatcherPhone;
  const main = {
    phone: {
      label: t.next,
      disabled: !phoneReady || waitUntil !== null,
      onPress: () => requestCode('telegram'),
    },
    code: {
      label: t.next,
      disabled: code.length < CODE_LENGTH,
      onPress: () => verify(code),
    },
    name: { label: t.finish, disabled: !name.trim(), onPress: () => verify(code) },
  }[step];

  return (
    <Screen
      header={
        <Header
          title={step === 'name' ? t.nameTitle : t.title}
          subtitle={
            {
              phone: t.subtitle,
              code: format(t.sentTo, { phone: `+992 ${formatPhone(phone)}` }),
              name: undefined,
            }[step]
          }
          onBack={step === 'phone' ? undefined : toPhone}
        />
      }
      banner={problem && <Banner text={problem} />}
      footer={
        <BottomBar>
          <Button {...main} busy={checking} />
        </BottomBar>
      }
    >
      <Card>
        {step === 'phone' && (
          <>
            <Segmented<Language>
              label={gallery.language}
              options={[
                { value: 'ru', label: 'Русский' },
                { value: 'tg', label: 'Тоҷикӣ' },
              ]}
              value={language}
              onChange={chooseLanguage}
            />
            <PhoneField
              value={phone}
              onChange={(digits) => {
                setPhone(digits);
                // ограничение действует на номер, у другого номера своё
                setWaitUntil(null);
                clear();
              }}
            />
          </>
        )}
        {step === 'code' && (
          <CodeField
            autoFocus
            value={code}
            error={codeError}
            onChange={(value) => {
              setCode(value);
              setCodeError(undefined);
              if (value.length === CODE_LENGTH) void verify(value);
            }}
          />
        )}
        {step === 'name' && (
          <Field
            autoFocus
            label={gallery.name}
            hint={gallery.nameHint}
            value={name}
            onChangeText={setName}
            maxLength={NAME_MAX}
            autoComplete="name"
            textContentType="name"
          />
        )}
        {waitUntil && step !== 'name' && (
          <Txt variant="small" color="muted">
            {t.resendIn}{' '}
            <Countdown
              variant="small"
              until={waitUntil}
              serverOffset={0}
              onEnd={() => setWaitUntil(null)}
            />
          </Txt>
        )}
        {step === 'code' && (
          <Button
            variant="secondary"
            label={t.resend}
            disabled={waitUntil !== null}
            onPress={() => requestCode('telegram')}
          />
        )}
        {step !== 'name' && (
          <Button
            variant="secondary"
            label={gallery.getSms}
            disabled={!phoneReady || waitUntil !== null}
            onPress={() => requestCode('sms')}
          />
        )}
        {dispatcher && (
          <Button
            variant="text"
            label={gallery.callDispatcher}
            onPress={() => void Linking.openURL(`tel:${dispatcher}`).catch(() => undefined)}
          />
        )}
      </Card>
      {step === 'phone' && <LegalLinks />}
    </Screen>
  );
}
