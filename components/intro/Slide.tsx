import { Image, StyleSheet, Text, View } from "react-native";

const PRIMARY = "#294956";

type Props = {
  title: string;
  subtitle: string;
  image?: number;
};

export default function Slide({ title, subtitle, image }: Props) {
  return (
    <View style={styles.container}>
      {image ? <Image source={image} style={styles.image} /> : null}
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.subtitle}>{subtitle}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // paddingBottom reserva o espaço dos dots + botão, fazendo o conteúdo centralizado subir.
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingBottom: 170,
  },
  image: { width: 220, height: 220, resizeMode: "contain", marginBottom: 24 },
  title: { fontSize: 24, fontWeight: "700", color: PRIMARY, textAlign: "center" },
  subtitle: {
    fontSize: 16,
    color: "#516e7a",
    textAlign: "center",
    marginTop: 8,
    lineHeight: 22,
  },
});
