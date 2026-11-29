import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Small Java 11+ client for MailGate's inbox OTP API.
 *
 * <p>Open inboxes need no authentication. For a password-protected inbox, call
 * {@link #authenticate(String, String)} once before fetching or waiting for an OTP.</p>
 */
public final class MailGateClient {
    private static final Duration DEFAULT_POLL_INTERVAL = Duration.ofSeconds(1);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);

    private final String baseUrl;
    private final HttpClient httpClient;
    private final Duration pollInterval;
    private final Map<String, String> inboxTokens = new ConcurrentHashMap<>();

    public MailGateClient(String baseUrl) {
        this(baseUrl, DEFAULT_POLL_INTERVAL);
    }

    public MailGateClient(String baseUrl, Duration pollInterval) {
        if (baseUrl == null || baseUrl.trim().isEmpty()) {
            throw new IllegalArgumentException("baseUrl must not be blank");
        }
        String normalizedBaseUrl = baseUrl.trim().replaceAll("/+$", "");
        URI baseUri = URI.create(normalizedBaseUrl);
        String scheme = baseUri.getScheme();
        if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))) {
            throw new IllegalArgumentException("baseUrl must use http or https");
        }
        if (baseUri.getHost() == null) {
            throw new IllegalArgumentException("baseUrl must include a host");
        }
        if (pollInterval == null || pollInterval.isZero() || pollInterval.isNegative()) {
            throw new IllegalArgumentException("pollInterval must be greater than zero");
        }

        this.baseUrl = normalizedBaseUrl;
        this.pollInterval = pollInterval;
        this.httpClient = HttpClient.newBuilder().connectTimeout(REQUEST_TIMEOUT).build();
    }

    /**
     * Authenticates a password-protected inbox and caches its short-lived token.
     * For an open inbox, the API returns no token and this method returns null.
     */
    public String authenticate(String email, String password) throws IOException, InterruptedException {
        requireEmail(email);
        if (password == null || password.isEmpty()) {
            throw new IllegalArgumentException("password must not be empty");
        }

        String body = "{\"email\":" + quoteJson(email.trim())
                + ",\"password\":" + quoteJson(password) + "}";
        String response = sendJson("/api/inbox/open", "POST", body, null);
        String token = jsonString(response, "inboxToken");
        String key = normalizeEmail(email);
        if (token == null || token.isEmpty()) {
            inboxTokens.remove(key);
            return null;
        }
        inboxTokens.put(key, token);
        return token;
    }

    /** Fetches the latest extracted OTP, or a result with {@code found == false}. */
    public OtpResult getLatestOtp(String email, Instant since) throws IOException, InterruptedException {
        requireEmail(email);
        StringBuilder path = new StringBuilder("/api/inbox/latest-otp?email=")
                .append(queryValue(email.trim()));
        if (since != null) {
            path.append("&since=").append(queryValue(since.toString()));
        }

        String token = inboxTokens.get(normalizeEmail(email));
        String response = sendJson(path.toString(), "GET", null, token);
        boolean found = jsonBoolean(response, "found");
        return new OtpResult(
                found,
                jsonString(response, "otpCode"),
                jsonString(response, "verificationLink"));
    }

    /** Waits for an OTP using the client's configured polling interval. */
    public String waitForOtp(String email, long timeoutSeconds) throws IOException, InterruptedException {
        return waitForOtp(email, timeoutSeconds, null);
    }

    /** Waits for a new OTP, optionally ignoring messages received before {@code since}. */
    public String waitForOtp(String email, long timeoutSeconds, Instant since)
            throws IOException, InterruptedException {
        requireEmail(email);
        if (timeoutSeconds < 0) {
            throw new IllegalArgumentException("timeoutSeconds must not be negative");
        }

        long timeoutNanos = Duration.ofSeconds(timeoutSeconds).toNanos();
        long startedAt = System.nanoTime();
        while (true) {
            OtpResult result = getLatestOtp(email, since);
            if (result.isFound() && result.getOtpCode() != null && !result.getOtpCode().isEmpty()) {
                return result.getOtpCode();
            }

            long remainingNanos = timeoutNanos - (System.nanoTime() - startedAt);
            if (remainingNanos <= 0) {
                throw new IOException("Timed out waiting for an OTP for " + email);
            }
            long sleepMillis = Math.min(pollInterval.toMillis(), Math.max(1, remainingNanos / 1_000_000));
            Thread.sleep(sleepMillis);
        }
    }

    private String sendJson(String path, String method, String body, String token)
            throws IOException, InterruptedException {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(baseUrl + path))
                .timeout(REQUEST_TIMEOUT)
                .header("Accept", "application/json");
        if (body != null) {
            builder.header("Content-Type", "application/json; charset=utf-8")
                    .method(method, HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
        } else {
            builder.GET();
        }
        if (token != null && !token.isEmpty()) {
            builder.header("X-Inbox-Token", token);
        }

        HttpResponse<String> response = httpClient.send(
                builder.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            String detail = response.body();
            try {
                String message = jsonString(response.body(), "message");
                if (message != null && !message.isEmpty()) detail = message;
            } catch (IOException ignored) {
                // Keep the original body when the server did not return the expected JSON error shape.
            }
            throw new IOException("MailGate returned HTTP " + response.statusCode() + ": " + detail);
        }
        return response.body();
    }

    private static void requireEmail(String email) {
        if (email == null || email.trim().isEmpty()) {
            throw new IllegalArgumentException("email must not be blank");
        }
    }

    private static String normalizeEmail(String email) {
        return email.trim().toLowerCase(Locale.ROOT);
    }

    private static String queryValue(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    private static String quoteJson(String value) {
        StringBuilder escaped = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"': escaped.append("\\\""); break;
                case '\\': escaped.append("\\\\"); break;
                case '\b': escaped.append("\\b"); break;
                case '\f': escaped.append("\\f"); break;
                case '\n': escaped.append("\\n"); break;
                case '\r': escaped.append("\\r"); break;
                case '\t': escaped.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        escaped.append(String.format("\\u%04x", (int) c));
                    } else {
                        escaped.append(c);
                    }
            }
        }
        return escaped.append('"').toString();
    }

    private static String jsonString(String json, String field) throws IOException {
        String raw = jsonValue(json, field);
        if (raw == null || "null".equals(raw)) {
            return null;
        }
        if (raw.length() < 2 || raw.charAt(0) != '"' || raw.charAt(raw.length() - 1) != '"') {
            throw new IOException("MailGate response field '" + field + "' is not a JSON string");
        }
        return decodeJsonString(raw, field);
    }

    private static boolean jsonBoolean(String json, String field) throws IOException {
        String value = jsonValue(json, field);
        if ("true".equals(value)) return true;
        if ("false".equals(value)) return false;
        throw new IOException("MailGate response field '" + field + "' is not a JSON boolean");
    }

    private static String jsonValue(String json, String field) throws IOException {
        int[] cursor = {skipWhitespace(json, 0)};
        if (cursor[0] >= json.length() || json.charAt(cursor[0]++) != '{') {
            throw new IOException("MailGate response is not a JSON object");
        }

        while (true) {
            cursor[0] = skipWhitespace(json, cursor[0]);
            if (cursor[0] >= json.length() || json.charAt(cursor[0]) == '}') break;
            String key = readJsonString(json, cursor);
            cursor[0] = skipWhitespace(json, cursor[0]);
            if (cursor[0] >= json.length() || json.charAt(cursor[0]++) != ':') {
                throw new IOException("Invalid JSON object in MailGate response");
            }

            cursor[0] = skipWhitespace(json, cursor[0]);
            int valueStart = cursor[0];
            int valueEnd = skipJsonValue(json, valueStart);
            if (field.equals(key)) return json.substring(valueStart, valueEnd).trim();

            cursor[0] = skipWhitespace(json, valueEnd);
            if (cursor[0] < json.length() && json.charAt(cursor[0]) == ',') {
                cursor[0]++;
            } else if (cursor[0] < json.length() && json.charAt(cursor[0]) == '}') {
                break;
            } else {
                throw new IOException("Invalid JSON object in MailGate response");
            }
        }
        throw new IOException("MailGate response is missing JSON field '" + field + "'");
    }

    private static int skipJsonValue(String json, int start) throws IOException {
        if (start >= json.length()) throw new IOException("Missing JSON value in MailGate response");
        if (json.charAt(start) == '"') {
            int[] cursor = {start};
            readJsonString(json, cursor);
            return cursor[0];
        }

        int depth = 0;
        boolean inString = false;
        boolean escaped = false;
        for (int i = start; i < json.length(); i++) {
            char c = json.charAt(i);
            if (inString) {
                if (escaped) escaped = false;
                else if (c == '\\') escaped = true;
                else if (c == '"') inString = false;
                continue;
            }
            if (c == '"') inString = true;
            else if (c == '{' || c == '[') depth++;
            else if (c == '}' || c == ']') {
                if (depth == 0) return i;
                depth--;
                if (depth == 0) return i + 1;
            } else if (c == ',' && depth == 0) {
                return i;
            }
        }
        if (inString || depth != 0) throw new IOException("Incomplete JSON value in MailGate response");
        return json.length();
    }

    private static int skipWhitespace(String value, int start) {
        int i = start;
        while (i < value.length() && Character.isWhitespace(value.charAt(i))) i++;
        return i;
    }

    private static String readJsonString(String json, int[] cursor) throws IOException {
        if (cursor[0] >= json.length() || json.charAt(cursor[0]++) != '"') {
            throw new IOException("Expected a JSON string in MailGate response");
        }
        StringBuilder decoded = new StringBuilder();
        while (cursor[0] < json.length()) {
            char c = json.charAt(cursor[0]++);
            if (c == '"') return decoded.toString();
            if (c < 0x20) throw new IOException("Invalid control character in MailGate JSON string");
            if (c != '\\') {
                decoded.append(c);
                continue;
            }
            if (cursor[0] >= json.length()) throw new IOException("Incomplete escape in MailGate JSON string");
            char escape = json.charAt(cursor[0]++);
            switch (escape) {
                case '"': decoded.append('"'); break;
                case '\\': decoded.append('\\'); break;
                case '/': decoded.append('/'); break;
                case 'b': decoded.append('\b'); break;
                case 'f': decoded.append('\f'); break;
                case 'n': decoded.append('\n'); break;
                case 'r': decoded.append('\r'); break;
                case 't': decoded.append('\t'); break;
                case 'u':
                    if (cursor[0] + 4 > json.length()) throw new IOException("Incomplete Unicode escape in MailGate JSON string");
                    try {
                        decoded.append((char) Integer.parseInt(json.substring(cursor[0], cursor[0] + 4), 16));
                    } catch (NumberFormatException invalidHex) {
                        throw new IOException("Invalid Unicode escape in MailGate JSON string", invalidHex);
                    }
                    cursor[0] += 4;
                    break;
                default: throw new IOException("Invalid escape in MailGate JSON string");
            }
        }
        throw new IOException("Unterminated JSON string in MailGate response");
    }

    private static String decodeJsonString(String raw, String field) throws IOException {
        int[] cursor = {0};
        String decoded = readJsonString(raw, cursor);
        if (cursor[0] != raw.length()) {
            throw new IOException("Invalid JSON string in MailGate response field '" + field + "'");
        }
        return decoded;
    }

    /** Result returned by the latest-OTP endpoint. */
    public static final class OtpResult {
        private final boolean found;
        private final String otpCode;
        private final String verificationLink;

        private OtpResult(boolean found, String otpCode, String verificationLink) {
            this.found = found;
            this.otpCode = otpCode;
            this.verificationLink = verificationLink;
        }

        public boolean isFound() { return found; }
        public String getOtpCode() { return otpCode; }
        public String getVerificationLink() { return verificationLink; }
    }
}
