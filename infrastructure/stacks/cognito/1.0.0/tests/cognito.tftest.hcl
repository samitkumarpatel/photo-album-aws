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

run "uppercase_admin_email_is_rejected" {
  command = plan
  variables { admin_email = "Admin@example.com" }
  expect_failures = [var.admin_email]
}
