import { radius, size, space } from '@taxi/tokens';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { format } from '@taxi/i18n';
import { IconButton } from './icon-button';
import { Icon } from './icons';
import { Txt } from './text';
import { useColors, useMessages } from './theme';

interface SegmentedProps<Value extends string> {
  /** Что выбирают: читает диктор. */
  label: string;
  options: readonly { value: Value; label: string; disabled?: boolean }[];
  value: Value;
  onChange: (value: Value) => void;
}

export function Segmented<Value extends string>({
  label,
  options,
  value,
  onChange,
}: SegmentedProps<Value>) {
  const colors = useColors();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[styles.segmented, { backgroundColor: colors.well }]}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected, disabled: option.disabled === true }}
            disabled={option.disabled}
            onPress={() => onChange(option.value)}
            style={[
              styles.segment,
              // длинное слово среди четырёх иначе рвётся посередине
              options.length > 2 ? styles.segmentByText : styles.segmentEqual,
              selected && { backgroundColor: colors.selected },
              option.disabled && styles.disabled,
            ]}
          >
            <Txt variant="small" color={selected ? 'onSelected' : 'text'} center>
              {option.label}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

interface ChoicesProps<Value extends string> {
  /** Что выбирают: читает диктор. */
  label: string;
  options: readonly { value: Value; label: string; note?: string }[];
  disabled?: boolean;
  /** null: ещё не выбрали. */
  value: Value | null;
  onChange: (value: Value) => void;
}

/** Варианты строками: название слева, цена справа. */
export function Choices<Value extends string>({
  label,
  options,
  disabled = false,
  value,
  onChange,
}: ChoicesProps<Value>) {
  const colors = useColors();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.choices}>
      {options.map((option) => {
        const selected = option.value === value;
        const color = selected ? 'onSelected' : 'text';
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={[option.label, option.note].filter(Boolean).join(', ')}
            accessibilityState={{ checked: selected, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            style={[styles.choice, { backgroundColor: selected ? colors.selected : colors.well }]}
          >
            <Txt variant="strong" color={color}>
              {option.label}
            </Txt>
            {option.note && <Txt color={color}>{option.note}</Txt>}
          </Pressable>
        );
      })}
    </View>
  );
}

interface ToggleProps {
  label: string;
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}

/** Включить или выключить: название слева, переключатель справа. */
export function Toggle({ label, value, disabled = false, onChange }: ToggleProps) {
  const colors = useColors();
  return (
    <View style={styles.toggle}>
      <View style={styles.toggleLabel}>
        <Txt>{label}</Txt>
      </View>
      <Switch
        accessibilityRole="switch"
        accessibilityLabel={label}
        accessibilityState={{ checked: value, disabled }}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ true: colors.selected, false: colors.seatLine }}
        thumbColor={colors.card}
      />
    </View>
  );
}

interface StepperProps {
  label: string;
  value: string;
  onLess: () => void;
  onMore: () => void;
  canLess?: boolean;
  canMore?: boolean;
}

export function Stepper({
  label,
  value,
  onLess,
  onMore,
  canLess = true,
  canMore = true,
}: StepperProps) {
  const { ui } = useMessages();
  return (
    <View style={styles.stepper}>
      <IconButton
        icon="minus"
        label={`${label}: ${ui.less}`}
        onPress={onLess}
        disabled={!canLess}
      />
      <View
        accessible
        accessibilityLabel={`${label}: ${value}`}
        accessibilityLiveRegion="polite"
        style={styles.stepperValue}
      >
        <Txt variant="label" color="muted" center>
          {label}
        </Txt>
        <Txt variant="number" center>
          {value}
        </Txt>
      </View>
      <IconButton icon="plus" label={`${label}: ${ui.more}`} onPress={onMore} disabled={!canMore} />
    </View>
  );
}

const MAX_STARS = 5;

interface StarsProps {
  value: number;
  /** Нет: просто показываем оценку. */
  onChange?: (value: number) => void;
}

export function Stars({ value, onChange }: StarsProps) {
  const { ui } = useMessages();
  const stars = Array.from({ length: MAX_STARS }, (_, index) => index + 1);
  if (!onChange)
    return (
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={format(ui.stars, { value, max: MAX_STARS })}
        style={styles.stars}
      >
        {stars.map((star) => (
          <Icon
            key={star}
            name="star"
            size={18}
            color="holdLine"
            filled={star <= Math.round(value)}
          />
        ))}
      </View>
    );
  return (
    <View accessibilityRole="radiogroup" style={styles.stars}>
      {stars.map((star) => (
        <Pressable
          key={star}
          accessibilityRole="radio"
          accessibilityLabel={format(ui.star, { value: star, max: MAX_STARS })}
          accessibilityState={{ checked: star === value }}
          onPress={() => onChange(star)}
          style={styles.star}
        >
          <Icon name="star" size={36} color="holdLine" filled={star <= value} />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  segmented: {
    flexDirection: 'row',
    borderRadius: radius.segmented,
    padding: 3,
    gap: 2,
  },
  segment: {
    minHeight: size.touch,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.segment,
    paddingHorizontal: space.xs,
  },
  disabled: { opacity: 0.4 },
  segmentEqual: { flex: 1 },
  segmentByText: { flexGrow: 1, flexShrink: 1 },
  choices: { gap: space.sm },
  choice: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    // с переносом строк середину задаёт alignContent
    alignContent: 'center',
    justifyContent: 'space-between',
    columnGap: space.md,
    minHeight: size.secondary,
    borderRadius: radius.small,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.touch },
  toggleLabel: { flex: 1 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  stepperValue: { flex: 1 },
  stars: { flexDirection: 'row' },
  star: { width: size.touch, height: size.touch, alignItems: 'center', justifyContent: 'center' },
});
