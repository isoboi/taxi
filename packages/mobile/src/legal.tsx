import { space } from '@taxi/tokens';
import { Button, Sheet, Txt, useMessages } from '@taxi/ui';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

/** Правила и политика прямо в приложении: тексты те же, что на сайте, и работают без сети. */
export function LegalLinks() {
  const { login, site } = useMessages();
  const [opened, setOpened] = useState<'rules' | 'privacy' | null>(null);
  const parts =
    opened === 'rules'
      ? [
          { title: site.rulesPassengerTitle, items: site.rulesPassenger },
          { title: site.rulesDriverTitle, items: site.rulesDriver },
        ]
      : [...site.privacy, { title: site.deleteTitle, items: [site.deleteText] }];
  return (
    <View>
      <Txt variant="small" color="muted">
        {login.consent}
      </Txt>
      <View style={styles.links}>
        <Button variant="text" label={site.rulesTitle} onPress={() => setOpened('rules')} />
        <Button variant="text" label={site.privacyTitle} onPress={() => setOpened('privacy')} />
      </View>
      <Sheet
        visible={opened !== null}
        title={opened === 'rules' ? site.rulesTitle : site.privacyTitle}
        onClose={() => setOpened(null)}
      >
        {parts.map(({ title, items }) => (
          <View key={title} style={styles.part}>
            <Txt variant="heading">{title}</Txt>
            {items.map((item) => (
              <Txt key={item}>{item}</Txt>
            ))}
          </View>
        ))}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  links: { flexDirection: 'row', flexWrap: 'wrap' },
  part: { gap: space.sm },
});
