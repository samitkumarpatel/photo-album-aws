# Sign-in with emailed one-time codes, and passkeys when login_domain is set. Only admins create users; nobody has a
# password.
data "aws_region" "current" {}
data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  issuer     = "https://${aws_cognito_user_pool.this.endpoint}"
  prefix_url = "https://${aws_cognito_user_pool_domain.this.domain}.auth.${data.aws_region.current.region}.amazoncognito.com"
  login_url  = var.login_domain == null ? local.prefix_url : "https://${aws_cognito_user_pool_domain.login[var.login_domain].domain}"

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

  # PASSWORD is listed because Cognito does not allow removing it from this list. Users are created without one
  # and the app offers no way to set one. A token of the passkeys client could set one through Cognito's API.
  sign_in_policy {
    allowed_first_auth_factors = concat(["PASSWORD", "EMAIL_OTP"], var.login_domain == null ? [] : ["WEB_AUTHN"])
  }

  # A passkey is the only factor, so the device must confirm who is holding it (fingerprint, face or PIN).
  dynamic "web_authn_configuration" {
    for_each = local.custom_domain
    content {
      relying_party_id  = web_authn_configuration.value
      user_verification = "required"
    }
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

# Listing and removing one's own passkeys needs a scope that also allows other changes to the account. Only the passkeys
# page gets it, through this client: short tokens, which the API does not accept, and no writable attribute that matters.
resource "aws_cognito_user_pool_client" "passkeys" {
  for_each = local.custom_domain

  name         = "${var.name}-passkeys"
  user_pool_id = aws_cognito_user_pool.this.id

  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "aws.cognito.signin.user.admin"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = [for url in var.site_urls : "${url}/passkeys"]
  write_attributes                     = ["locale"] # empty would mean all, including the email address

  explicit_auth_flows           = ["ALLOW_USER_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  access_token_validity  = 15
  id_token_validity      = 15
  refresh_token_validity = 60 # Cognito's minimum; the page does not use it

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "minutes"
  }

  refresh_token_rotation {
    feature                    = "ENABLED"
    retry_grace_period_seconds = 0
  }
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
