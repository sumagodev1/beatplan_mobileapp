/**
 * PHASE10 §2.3 QR / barcode: a scanner sheet (expo-camera CameraView with the contract's barcode types and a torch
 * toggle). On the mock adapters (Jest, simulated device, a build without the camera module) the sheet offers a
 * "simulated scan" with a fixed test code instead. Typing the value by hand is always possible on the field itself.
 */
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { native } from '../core/native/registry';
import { Button } from './components';
import { useDevicePermission } from './devicePermission';
import { Sheet } from './forms/pickers';
import { font, radius, spacing, useTheme } from './theme';

export const BARCODE_TYPES = ['qr', 'ean13', 'ean8', 'code128', 'code39', 'upc_a', 'upc_e', 'datamatrix'] as const;
/** What the simulated scan returns (test value, not business data). */
export const MOCK_SCAN_TEXT = 'BP-TEST-0001';

export function QrScanSheet({ visible, onClose, onScanned, title, testID }: { visible: boolean; onClose: () => void; onScanned: (text: string) => void; title: string; testID: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const camera = useDevicePermission('camera');
  const [ready, setReady] = useState(false);
  const [torch, setTorch] = useState(false);
  const done = useRef(false);
  const simulated = native().kind === 'mock';

  useEffect(() => {
    if (!visible) return;
    done.current = false;
    if (simulated) return;
    let alive = true;
    void camera.ensure().then((ok) => alive && setReady(ok));
    return () => {
      alive = false;
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ask once per opening
  }, [visible, simulated]);

  const scanned = (text: string) => {
    if (done.current || !text) return;
    done.current = true;
    onScanned(text);
  };

  let body;
  if (simulated) {
    body = (
      <View style={{ gap: spacing.md }}>
        <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('qr.simulatedNote')}</Text>
        <Button testID={`${testID}-simulate`} icon="qr" title={t('qr.simulate')} onPress={() => scanned(MOCK_SCAN_TEXT)} />
      </View>
    );
  } else if (!ready) {
    body = <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('qr.needsCamera')}</Text>;
  } else {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { CameraView } = require('expo-camera') as typeof import('expo-camera');
    body = (
      <View style={{ gap: spacing.md }}>
        <View style={{ height: 320, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: '#000' }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            enableTorch={torch}
            barcodeScannerSettings={{ barcodeTypes: [...BARCODE_TYPES] }}
            onBarcodeScanned={(r) => scanned(r.data)}
          />
        </View>
        <Button testID={`${testID}-torch`} variant="secondary" icon="flash" title={torch ? t('qr.torchOff') : t('qr.torchOn')} onPress={() => setTorch((v) => !v)} />
      </View>
    );
  }

  return (
    <Sheet visible={visible} title={title} onClose={onClose} testID={testID} footer={null}>
      <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('qr.hint')}</Text>
      {body}
      {camera.sheet}
    </Sheet>
  );
}
