# Cognito can only send one-time codes through SES. The account stays in the SES sandbox, so every recipient must be a
# confirmed SES identity as well: SES emails them a link, valid for 24 hours.
resource "aws_ses_domain_identity" "sender" {
  domain = var.email_domain
}

resource "aws_route53_record" "ses_verification" {
  zone_id = var.route53_zone_id
  name    = "_amazonses.${var.email_domain}"
  type    = "TXT"
  ttl     = 600
  records = [aws_ses_domain_identity.sender.verification_token]
}

# Cognito rejects an unverified sender, so the user pool waits for this.
resource "aws_ses_domain_identity_verification" "sender" {
  domain     = aws_ses_domain_identity.sender.id
  depends_on = [aws_route53_record.ses_verification]
}

resource "aws_ses_domain_dkim" "sender" {
  domain = aws_ses_domain_identity.sender.domain
}

resource "aws_route53_record" "ses_dkim" {
  count = 3

  zone_id = var.route53_zone_id
  name    = "${aws_ses_domain_dkim.sender.dkim_tokens[count.index]}._domainkey.${var.email_domain}"
  type    = "CNAME"
  ttl     = 600
  records = ["${aws_ses_domain_dkim.sender.dkim_tokens[count.index]}.dkim.amazonses.com"]
}

resource "aws_ses_email_identity" "admin" {
  email = var.admin_email
}
