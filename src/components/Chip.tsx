import { Text, View } from "nsh";

export type ChipTone = "ghost" | "solid" | "primary" | "subtle" | "danger";

export interface ChipProps {
  label: string;
  active?: boolean;
  disabled?: boolean;
  tone?: ChipTone;
  rounded?: boolean;
  onPress: () => void;
}

function bgFor(tone: ChipTone | undefined, active: boolean | undefined): string {
  if (active) return "#A8C7FA";
  switch (tone) {
    case "primary":
      return "#A8C7FA";
    case "solid":
      return "#282A2C";
    case "subtle":
      return "rgba(168,199,250,0.14)";
    case "danger":
      return "transparent";
    default:
      return "transparent";
  }
}

function hoverBgFor(tone: ChipTone | undefined, active: boolean | undefined): string {
  if (active || tone === "primary") return "#C2D9FF";
  if (tone === "subtle") return "rgba(168,199,250,0.24)";
  if (tone === "danger") return "rgba(242,139,130,0.16)";
  if (tone === "solid") return "#333537";
  return "#282A2C";
}

function textColorFor(tone: ChipTone | undefined, active: boolean | undefined): string {
  if (active || tone === "primary") return "#062E6F";
  if (tone === "subtle") return "#A8C7FA";
  if (tone === "danger") return "#F28B82";
  if (tone === "solid") return "#E3E3E3";
  return "#C4C7C5";
}

/** Reactive pill button: reads props inside JSX bindings so signal changes update live. */
export function Chip(props: ChipProps) {
  return (
    <View
      role="button"
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        height: 30,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: props.rounded === false ? 8 : 999,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: bgFor(props.tone, props.active),
        opacity: props.disabled ? 0.35 : 1,
        cursor: props.disabled ? "default" : "pointer",
      }}
      hoverStyle={{
        backgroundColor: props.disabled
          ? bgFor(props.tone, props.active)
          : hoverBgFor(props.tone, props.active),
      }}
      activeStyle={{ opacity: props.disabled ? 0.35 : 0.8 }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: textColorFor(props.tone, props.active),
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}
