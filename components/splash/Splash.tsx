import { useCallback, useEffect, useRef } from 'react';
import { Image, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

const PRIMARY = '#294956';

export default function Splash({ onDone, onReady }: { onDone: () => void; onReady?: () => void }) {
  const { width } = useWindowDimensions();
  const gifWidth = width * 1.6;
  const gifHeight = gifWidth / 3.8;

  const opacity = useSharedValue(0);
  const scale = useSharedValue(0.9);

  useEffect(() => {
    opacity.value = withTiming(1, { duration: 600, easing: Easing.out(Easing.cubic) });
    scale.value = withTiming(1, { duration: 800, easing: Easing.out(Easing.back(1.1)) });
    const t = setTimeout(onDone, 1200);
    return () => clearTimeout(t);
  }, [onDone, opacity, scale]);

  // Avisa que o fundo (#294956) já está pintado → o caller esconde o splash NATIVO
  // exatamente agora, sem frame branco no meio. Dispara uma única vez.
  const readyRef = useRef(false);
  const handleLayout = useCallback(() => {
    if (readyRef.current) return;
    readyRef.current = true;
    requestAnimationFrame(() => onReady?.());
  }, [onReady]);

  const logoStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));

  return (
    <View onLayout={handleLayout} style={{ flex: 1, backgroundColor: PRIMARY, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <Animated.View style={[logoStyle, { overflow: 'visible' }]}>
        <Image source={require('@/assets/images/tirvu.gif')} style={{ width: gifWidth, height: gifHeight, resizeMode: 'contain' }} />
      </Animated.View>
    </View>
  );
}
