# Sign-in with emailed one-time codes. Only admins create users; nobody has a password.
data "aws_region" "current" {}
data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  issuer    = "https://${aws_cognito_user_pool.this.endpoint}"
  login_url = "https://${aws_cognito_user_pool_domain.this.domain}.auth.${data.aws_region.current.region}.amazoncognito.com"

  identity_arn_prefix = "arn:${data.aws_partition.current.partition}:ses:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:identity"
}

resource "aws_cognito_user_pool" "this" {
  name                = var.name
  user_pool_tier      = "ESSENTIALS" # managed login and email codes
  deletion_protection = "ACTIVE"

  # Cannot be changed after creation.
  username_attributes = ["email"]

  username_configuration {
    case_sensitive = false
  }

  # PASSWORD is listed because Cognito does not allow removing it from this list. Users are created without one,
  # and neither account recovery nor the app client gives them a way to set one.
  sign_in_policy {
    allowed_first_auth_factors = ["PASSWORD", "EMAIL_OTP"]
  }

  # Users with MFA cannot sign in with a one-time code.
  mfa_configuration = "OFF"

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }

  email_configuration {
    email_sending_account = "DEVELOPER"
    source_arn            = aws_ses_domain_identity_verification.sender.arn
    from_email_address    = "${var.sender_name} <no-reply@${var.email_domain}>"
  }
}

resource "aws_cognito_user_pool_domain" "this" {
  domain                = var.login_domain_prefix
  user_pool_id          = aws_cognito_user_pool.this.id
  managed_login_version = 2
}

resource "aws_cognito_user_pool_client" "web" {
  name         = "${var.name}-web"
  user_pool_id = aws_cognito_user_pool.this.id

  # Browser app: no secret, authorization code with PKCE.
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = [for url in var.site_urls : "${url}/auth/callback"]
  logout_urls                          = [for url in var.site_urls : "${url}/"]

  # Refresh token rotation requires ALLOW_REFRESH_TOKEN_AUTH to be absent.
  explicit_auth_flows           = ["ALLOW_USER_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = var.session_days

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 60
  }
}

# Managed login shows nothing for a client until it has a style.
resource "aws_cognito_managed_login_branding" "web" {
  user_pool_id                = aws_cognito_user_pool.this.id
  client_id                   = aws_cognito_user_pool_client.web.id
  use_cognito_provided_values = true
}

resource "aws_cognito_user_group" "admin" {
  name         = "admin"
  description  = "May manage users"
  user_pool_id = aws_cognito_user_pool.this.id
}

resource "aws_cognito_user" "admin" {
  user_pool_id   = aws_cognito_user_pool.this.id
  username       = var.admin_email
  message_action = "SUPPRESS"

  attributes = {
    email          = var.admin_email
    email_verified = true
  }
}

resource "aws_cognito_user_in_group" "admin" {
  user_pool_id = aws_cognito_user_pool.this.id
  group_name   = aws_cognito_user_group.admin.name
  username     = aws_cognito_user.admin.username
}
