import React, { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, Share, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { Text } from "~/components/ui/text";
import { WEB_BASE_URL } from "~/lib/constants";
import { getContent } from "~/lib/hive-utils";
import { t } from "~/lib/i18n";
import { privateAncestor, type ChainPost } from "~/lib/private-post";
import { theme } from "~/lib/theme";

export const privateCover = require("../../assets/images/private-post-noise.png");

export function openPrivatePage(path: string) {
  const url = WEB_BASE_URL + path;
  const share = () => { void Share.share({message:url}).catch(() => Alert.alert(url)); };
  Alert.alert(t("private.wallet"), t("private.wallet_hint"), [
    {text:t("private.share"), onPress:share},
    {text:t("private.open"), onPress:() => { void Linking.openURL(url).catch(share); }},
    {text:t("common.cancel"), style:"cancel"},
  ]);
}

export function PrivatePostCard({post}: {post: Pick<ChainPost,"author"|"permlink">}) {
  return <Pressable accessibilityRole="button" onPress={() => openPrivatePage("/post/" + encodeURIComponent(post.author) + "/" + encodeURIComponent(post.permlink))} style={styles.card}>
    <Image source={privateCover} contentFit="cover" style={styles.cover}/>
    <Text>{t("private.title")} · @{post.author}</Text>
  </Pressable>;
}

export function ThreadGate({author, permlink, children, fallback}: {
  author:string; permlink:string; children:React.ReactNode; fallback:(blocked:React.ReactNode)=>React.ReactNode;
}) {
  const [state,setState] = useState<"loading"|"error"|"public"|ChainPost>("loading");
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    privateAncestor(author,permlink,getContent).then(post => { if (active) setState(post ?? "public"); })
      .catch(() => { if (active) setState("error"); });
    return () => { active = false; };
  }, [author,permlink,attempt]);
  if (state === "public") return <>{children}</>;
  return <>{fallback(state === "loading" ? <ActivityIndicator /> : state === "error" ?
    <Pressable onPress={() => {setState("loading");setAttempt(n=>n+1);}}><Text>{t("private.retry")}</Text></Pressable> :
    <PrivatePostCard post={state} />)}</>;
}

const styles = StyleSheet.create({
  card:{width:"100%",backgroundColor:theme.colors.card,padding:theme.spacing.sm},
  cover:{width:"100%",aspectRatio:1200/630},
});
