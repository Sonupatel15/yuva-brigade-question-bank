package mail

import (
	"fmt"
	"net/url"
)

// Render builds the subject and plain-text body for a template. Links use PUBLIC_ORIGIN.
func Render(template string, p map[string]string, origin string) (string, string) {
	name := p["name"]
	if name == "" {
		name = "there"
	}
	link := func(path string) string { return origin + path + "?token=" + url.QueryEscape(p["token"]) }
	switch template {
	case "verify_email":
		return "Verify your email address",
			fmt.Sprintf("Hello %s,\n\nPlease verify your email address to activate your account:\n%s\n\nThe link is valid for 24 hours. If you did not register, you can ignore this email.\n", name, link("/verify-email"))
	case "invite":
		return "You have been invited to the Question Paper Platform",
			fmt.Sprintf("Hello %s,\n\nAn account has been created for you (role: %s). Set your password here:\n%s\n\nThe link is valid for 72 hours.\n", name, p["role"], link("/accept-invite"))
	case "password_reset":
		return "Reset your password",
			fmt.Sprintf("Hello %s,\n\nUse this link to set a new password:\n%s\n\nThe link is valid for 30 minutes and can be used once. If you did not ask for this, ignore this email; your password stays unchanged.\n", name, link("/reset-password"))
	case "test":
		return "Test email from the Question Paper Platform",
			"This is a test email sent by qpctl mail test. If you can read it, email delivery works.\n"
	}
	return "Message from the Question Paper Platform", p["body"]
}
