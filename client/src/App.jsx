import React, { useState, useCallback } from "react";
import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  Text,
  Button,
  Banner,
  Divider,
  List,
} from "@shopify/polaris";
import { getSessionToken } from "@shopify/app-bridge/utilities";
import { useAppBridge } from "@shopify/app-bridge-react";

export default function App() {
  const app = useAppBridge();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const handleSync = useCallback(async () => {
    setLoading(true);
    setResult(null);
    setError(null);
    try {
      const sessionToken = await getSessionToken(app);
      const res = await fetch("/api/sync-colors", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail ?? data.error ?? `Server error ${res.status}`);
      }
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [app]);

  return (
    <Page title="RS Digital Tools" subtitle="JSLIDES store management">
      <BlockStack gap="400">
        <Card>
          <BlockStack gap="400">
            <Text variant="headingMd" as="h2">
              Color Swatch Sync
            </Text>
            <Divider />
            <Text as="p" tone="subdued">
              Scans all active JSLIDES products, extracts the dominant color
              from each product image, and writes the{" "}
              <strong>color_hex</strong>, <strong>color_label</strong>, and{" "}
              <strong>color_siblings</strong> metafields to Shopify.
            </Text>
            <InlineStack align="start">
              <Button
                variant="primary"
                size="large"
                loading={loading}
                onClick={handleSync}
              >
                {loading ? "Syncing…" : "Sync Colors Now"}
              </Button>
            </InlineStack>
            {result && (
              <Banner
                tone="success"
                onDismiss={() => setResult(null)}
              >
                <Text as="p">
                  ✅ Sync complete — {result.updated} product
                  {result.updated === 1 ? "" : "s"} updated across{" "}
                  {result.groups} color group
                  {result.groups === 1 ? "" : "s"}.
                </Text>
              </Banner>
            )}
            {error && (
              <Banner
                tone="critical"
                onDismiss={() => setError(null)}
              >
                <Text as="p">❌ Sync failed: {error}</Text>
              </Banner>
            )}
          </BlockStack>
        </Card>
        <Card>
          <BlockStack gap="300">
            <Text variant="headingMd" as="h2">
              What this does
            </Text>
            <Divider />
            <List type="bullet">
              <List.Item>Fetches all active products from JSLIDES</List.Item>
              <List.Item>Groups products by title to find color variants</List.Item>
              <List.Item>Extracts dominant color from each product image</List.Item>
              <List.Item>
                Writes <strong>color_hex</strong>, <strong>color_label</strong>,
                and <strong>color_siblings</strong> metafields to each product
              </List.Item>
              <List.Item>Renames "Shoe size" → "Size" option if needed</List.Item>
            </List>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
