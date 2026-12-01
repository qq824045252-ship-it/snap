import { Text, View } from "nsh";

export interface ChipProps {
  label: string;
  active?: boolean;
  tone?: "ghost" | "solid";
  onPress: () => void;
}

/** A small pill the app draws itself; `nsh/base` gives behavior, the look is here. */
export function Chip(props: ChipProps) {
  const active = props.active === true;
  const solid = props.tone === "solid";
  return (
    <View
      role="button"
      onPress={props.onPress}
      style={{
        height: 28,
        paddingLeft: 11,
        paddingRight: 11,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: active ? "#A8C7FA" : solid ? "#282A2C" : "transparent",
        cursor: "pointer",
      }}
      hoverStyle={{ backgroundColor: active ? "#BCD5FB" : "#2F3133" }}
      activeStyle={{ opacity: 0.8 }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: active ? "#062E6F" : solid ? "#E3E3E3" : "#A8ABB0",
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}
