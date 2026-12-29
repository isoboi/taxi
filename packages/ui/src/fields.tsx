import { radius, size, space } from '@taxi/tokens';
import { type ReactNode, useState } from 'react';
import { StyleSheet, TextInput, type TextInputProps, View } from 'react-native';
import { fontStyle, MAX_FONT_SCALE, Txt } from './text';
import { useColors, useMessages } from './theme';

// высоту строки в поле ввода не задаём, даже undefined: на Android текст становится невидимым
const { fontFamily, fontSize } = fontStyle('body');
const inputFont = { fontFamily, fontSize };

interface FieldProps extends Omit<TextInputProps, 'style' | 'onChange'> {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  hint?: string;
  error?: string;
  prefix?: ReactNode;
}

export function Field({ label, hint, error, prefix, ...input }: FieldProps) {
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  const note = error ?? hint;
  const borderColor = error ? colors.dangerText : focused ? colors.focus : colors.seatLine;
  return (
    <View style={styles.field}>
      <Txt variant="label" color="muted">
        {label}
      </Txt>
      <View
        style={[
          styles.box,
          { backgroundColor: colors.card, borderColor, borderWidth: focused || error ? 2 : 1 },
        ]}
      >
        {prefix}
        <TextInput
          accessibilityLabel={label}
          accessibilityHint={note}
          placeholderTextColor={colors.muted}
          selectionColor={colors.focus}
          {...input}
          onFocus={(event) => {
            setFocused(true);
            input.onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            input.onBlur?.(event);
          }}
          style={[inputFont, styles.input, { color: colors.text }]}
        />
      </View>
      {note && (
        <Txt
          variant="small"
          color={error ? 'dangerText' : 'muted'}
          accessibilityLiveRegion={error ? 'polite' : 'none'}
        >
          {note}
        </Txt>
      )}
    </View>
  );
}

export const PHONE_LENGTH = 9;

/** Номер могли вставить целиком: «+992 90 000 00 00». */
export function phoneDigits(text: string): string {
  const digits = text.replace(/\D/g, '');
  const withCountry = text.includes('+') || digits.length === PHONE_LENGTH + 3;
  return (withCountry && digits.startsWith('992') ? digits.slice(3) : digits).slice(
    0,
    PHONE_LENGTH,
  );
}

export function formatPhone(digits: string): string {
  return [digits.slice(0, 2), digits.slice(2, 5), digits.slice(5, 7), digits.slice(7, 9)]
    .filter(Boolean)
    .join(' ');
}

interface PhoneFieldProps {
  /** Только 9 цифр, без +992. */
  value: string;
  onChange: (digits: string) => void;
  label?: string;
  hint?: string;
  error?: string;
  editable?: boolean;
}

export function PhoneField({ value, onChange, label, ...field }: PhoneFieldProps) {
  const { ui } = useMessages();
  return (
    <Field
      label={label ?? ui.phone}
      value={formatPhone(value)}
      onChangeText={(text) => onChange(phoneDigits(text))}
      {...field}
      prefix={<Txt variant="strong">+992</Txt>}
      placeholder="90 000 00 00"
      keyboardType="phone-pad"
      autoComplete="tel-national"
      textContentType="telephoneNumber"
    />
  );
}

const CODE_LENGTH = 4;

interface CodeFieldProps {
  value: string;
  onChange: (code: string) => void;
  error?: string;
  autoFocus?: boolean;
}

/** Поле одно, клетки нарисованы под ним: так телефон сам подставляет код из сообщения. */
export function CodeField({ value, onChange, error, autoFocus }: CodeFieldProps) {
  const colors = useColors();
  const { ui } = useMessages();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Txt variant="label" color="muted">
        {ui.code}
      </Txt>
      <View>
        <View
          style={styles.cells}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {Array.from({ length: CODE_LENGTH }, (_, index) => {
            const active = focused && index === Math.min(value.length, CODE_LENGTH - 1);
            return (
              <View
                key={index}
                style={[
                  styles.cell,
                  {
                    backgroundColor: colors.card,
                    borderColor: error
                      ? colors.dangerText
                      : active
                        ? colors.focus
                        : colors.seatLine,
                    borderWidth: active || error ? 2 : 1,
                  },
                ]}
              >
                <Txt variant="number" maxFontSizeMultiplier={MAX_FONT_SCALE}>
                  {value[index] ?? ''}
                </Txt>
              </View>
            );
          })}
        </View>
        <TextInput
          accessibilityLabel={ui.code}
          accessibilityHint={error}
          autoFocus={autoFocus}
          value={value}
          onChangeText={(text) => onChange(text.replace(/\D/g, '').slice(0, CODE_LENGTH))}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          keyboardType="number-pad"
          autoComplete="sms-otp"
          textContentType="oneTimeCode"
          caretHidden
          style={[StyleSheet.absoluteFill, styles.hiddenInput]}
        />
      </View>
      {error && (
        <Txt variant="small" color="dangerText" accessibilityLiveRegion="polite">
          {error}
        </Txt>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.xs },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: size.secondary,
    borderRadius: radius.small,
    paddingHorizontal: space.md,
  },
  input: { flex: 1, paddingVertical: space.sm },
  cells: { flexDirection: 'row', gap: space.sm },
  cell: {
    flex: 1,
    maxWidth: 72,
    height: size.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.small,
  },
  // прозрачный цвет текста Android не слушает, а при opacity 0 iPhone не принимает нажатия
  hiddenInput: { opacity: 0.02 },
});
