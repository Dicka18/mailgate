# Java 11+ example

`MailGateClient` uses only the Java standard library. It calls the current MailGate endpoints:

- `POST /api/inbox/open` to authenticate a password-protected inbox.
- `GET /api/inbox/latest-otp` to fetch the newest extracted code.

Open inboxes do not need a token. For a protected inbox, call `authenticate` once; the client stores the returned short-lived token and sends it in the `X-Inbox-Token` header. The token expires after two hours, so authenticate again if a later request reports an expired or invalid token.

## Usage

Save the following as `examples/java/MailGateExample.java`:

```java
import java.time.Duration;
import java.time.Instant;

public class MailGateExample {
    public static void main(String[] args) throws Exception {
        String baseUrl = System.getenv("MAILGATE_URL");
        String email = System.getenv("MAILGATE_EMAIL");
        String password = System.getenv("MAILGATE_INBOX_PASSWORD");

        MailGateClient mailGate = new MailGateClient(baseUrl, Duration.ofSeconds(2));
        if (password != null && !password.isEmpty()) {
            mailGate.authenticate(email, password);
        }

        Instant since = Instant.now().minusSeconds(60);
        MailGateClient.OtpResult latest = mailGate.getLatestOtp(email, since);
        if (latest.isFound()) {
            System.out.println("Latest OTP: " + latest.getOtpCode());
        }

        String nextCode = mailGate.waitForOtp(email, 30, since);
        System.out.println("Next OTP: " + nextCode);
    }
}
```

From the repository root, compile and run it with Java 11 or newer:

```bash
javac --release 11 examples/java/MailGateClient.java examples/java/MailGateExample.java
java -cp examples/java MailGateExample
```

Set `MAILGATE_URL`, `MAILGATE_EMAIL`, and, only for a password-protected inbox, `MAILGATE_INBOX_PASSWORD` before running. Use a test inbox and do not commit real credentials.

`waitForOtp(email, timeoutSeconds)` uses the client's configured polling interval. The overload accepting `Instant since` ignores older messages. `getLatestOtp` returns an `OtpResult` containing `isFound()`, `getOtpCode()`, and `getVerificationLink()`.
