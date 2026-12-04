import { Theme } from "@/utils/Utils";
import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { Pressable, Text } from "react-native";

type ButtonProps = {
  onPress: any;
  variant?: string;
  text: string;
  disabled?: boolean;
  icon: React.ComponentProps<typeof Ionicons>["name"];
};

const Button = (props: ButtonProps) => {
  const { onPress, disabled = false, text, icon, variant = "primary" } = props;

  const getColorByVariant = () => {
    switch (variant) {
      case `danger`:
        return Theme.Colors.Danger;
      case `primary`:
        return Theme.Colors.Primary;
      case `success`:
        return Theme.Colors.Success;
      case `warning`:
        return Theme.Colors.Warning;
    }
  };

  return (
    <Pressable
      onPress={onPress}
      style={{
        marginTop: 18,
        backgroundColor: getColorByVariant(),
        paddingHorizontal: 24,
        paddingVertical: 16,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "row",
        gap: 8,
        opacity: disabled ? 0.5 : 1,
        shadowColor: "#000",
        shadowOpacity: 0.12,
        shadowRadius: 8,
        elevation: 3,
      }}
      disabled={disabled}
    >
      <Text style={{ color: "white", fontWeight: "700", fontSize: 16 }}>
        {text}
      </Text>
      <Ionicons name={icon} size={18} color="white" />
    </Pressable>
  );
};

Button.displayName = "Button";

export default Button;
