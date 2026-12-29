# Optional sign-in address on the site's own domain. Passkeys belong to this hostname: changing it later makes every
# registered passkey unusable. The Cognito prefix domain in main.tf stays available next to it.
#
# Cognito checks that the parent domain resolves to an A record before it accepts the custom domain.
locals {
  custom_domain = var.login_domain == null ? toset([]) : toset([var.login_domain])
}

# Cognito serves the domain through CloudFront, which only takes certificates from us-east-1.
resource "aws_acm_certificate" "login" {
  for_each = local.custom_domain
  provider = aws.us_east_1

  domain_name       = each.value
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "login_certificate" {
  for_each = local.custom_domain

  zone_id         = var.route53_zone_id
  name            = one(aws_acm_certificate.login[each.key].domain_validation_options).resource_record_name
  type            = one(aws_acm_certificate.login[each.key].domain_validation_options).resource_record_type
  records         = [one(aws_acm_certificate.login[each.key].domain_validation_options).resource_record_value]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "login" {
  for_each = local.custom_domain
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.login[each.key].arn
  validation_record_fqdns = [aws_route53_record.login_certificate[each.key].fqdn]
}

resource "aws_cognito_user_pool_domain" "login" {
  for_each = local.custom_domain

  domain                = each.value
  certificate_arn       = aws_acm_certificate_validation.login[each.key].certificate_arn
  user_pool_id          = aws_cognito_user_pool.this.id
  managed_login_version = 2
}
