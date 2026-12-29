# Run with `terraform init -backend=false && terraform test`; the provider is mocked.
mock_provider "aws" {
  mock_resource "aws_cognito_user_pool" {
    defaults = { id = "eu-north-1_Test12345", endpoint = "cognito-idp.eu-north-1.amazonaws.com/eu-north-1_Test12345" }
  }
  mock_resource "aws_ses_domain_identity_verification" {
    defaults = { arn = "arn:aws:ses:eu-north-1:123456789012:identity/example.com" }
  }
  mock_resource "aws_ses_domain_dkim" {
    defaults = { dkim_tokens = ["one", "two", "three"] }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/12345678-1234-1234-1234-123456789012"
      domain_validation_options = [{
        domain_name = "auth.example.com", resource_record_name = "_x.auth.example.com", resource_record_type = "CNAME", resource_record_value = "_y.acm-validations.aws"
      }]
    }
  }
  mock_resource "aws_acm_certificate_validation" {
    defaults = { certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/12345678-1234-1234-1234-123456789012" }
  }
}

variables {
  name                = "test"
  login_domain_prefix = "test"
  email_domain        = "example.com"
  route53_zone_id     = "Z1"
  sender_name         = "Test"
  admin_email         = "admin@example.com"
  site_urls           = ["https://example.com", "http://localhost:5173"]
}

run "email_codes_for_admin_created_users_only" {
  assert {
    condition     = aws_cognito_user_pool.this.admin_create_user_config[0].allow_admin_create_user_only
    error_message = "Public sign-up must stay off."
  }
  assert {
    condition     = contains(aws_cognito_user_pool.this.sign_in_policy[0].allowed_first_auth_factors, "EMAIL_OTP") && aws_cognito_user_pool.this.mfa_configuration == "OFF"
    error_message = "Email codes need EMAIL_OTP with MFA off."
  }
  assert {
    condition     = aws_cognito_user_pool_client.web.explicit_auth_flows == toset(["ALLOW_USER_AUTH"]) && !aws_cognito_user_pool_client.web.generate_secret
    error_message = "Rotation needs ALLOW_REFRESH_TOKEN_AUTH absent, and a browser client has no secret."
  }
  assert {
    condition     = aws_cognito_user_pool_client.web.callback_urls == toset(["https://example.com/auth/callback", "http://localhost:5173/auth/callback"])
    error_message = "Callback URLs must match the frontend's /auth/callback."
  }
}

run "passkeys_need_a_login_domain" {
  assert {
    condition     = !contains(aws_cognito_user_pool.this.sign_in_policy[0].allowed_first_auth_factors, "WEB_AUTHN") && length(aws_cognito_user_pool_domain.login) == 0 && length(aws_cognito_user_pool_client.passkeys) == 0 && output.dns_alias == null
    error_message = "Without login_domain there must be no passkeys, which would be tied to the prefix domain."
  }
}

run "login_domain_turns_on_passkeys" {
  variables { login_domain = "auth.example.com" }
  assert {
    condition     = toset(aws_cognito_user_pool.this.sign_in_policy[0].allowed_first_auth_factors) == toset(["PASSWORD", "EMAIL_OTP", "WEB_AUTHN"])
    error_message = "Passkeys are added next to email codes, which remain the fallback."
  }
  assert {
    condition     = aws_cognito_user_pool.this.web_authn_configuration[0].relying_party_id == "auth.example.com" && aws_cognito_user_pool.this.web_authn_configuration[0].user_verification == "required"
    error_message = "Passkeys must belong to the login domain and verify the user."
  }
  assert {
    condition     = output.login_url == "https://auth.example.com" && aws_cognito_user_pool_domain.login["auth.example.com"].managed_login_version == 2 && aws_cognito_user_pool_domain.this.domain == "test"
    error_message = "The login URL moves to the custom domain; the prefix domain stays."
  }
}

run "only_the_passkeys_client_can_change_the_account" {
  variables { login_domain = "auth.example.com" }
  assert {
    condition     = !contains(aws_cognito_user_pool_client.web.allowed_oauth_scopes, "aws.cognito.signin.user.admin")
    error_message = "The everyday session must not be able to change the account."
  }
  assert {
    condition     = aws_cognito_user_pool_client.passkeys["auth.example.com"].write_attributes == toset(["locale"]) && aws_cognito_user_pool_client.passkeys["auth.example.com"].access_token_validity == 15
    error_message = "The passkeys client must stay short-lived and unable to change the email address."
  }
  assert {
    condition     = aws_cognito_user_pool_client.passkeys["auth.example.com"].callback_urls == toset(["https://example.com/passkeys", "http://localhost:5173/passkeys"]) && length(aws_cognito_managed_login_branding.client) == 2
    error_message = "The client must return to the frontend's /passkeys and needs its own login style."
  }
}

run "uppercase_admin_email_is_rejected" {
  command = plan
  variables { admin_email = "Admin@example.com" }
  expect_failures = [var.admin_email]
}
