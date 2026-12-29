output "user_pool_id" {
  description = "User pool ID."
  value       = aws_cognito_user_pool.this.id
}

output "user_pool_arn" {
  description = "User pool ARN."
  value       = aws_cognito_user_pool.this.arn
}

output "issuer" {
  description = "Token issuer, also the OIDC authority the frontend uses."
  value       = local.issuer
}

output "client_id" {
  description = "Web app client ID. Public, not a secret."
  value       = aws_cognito_user_pool_client.web.id
}

output "passkey_client_id" {
  description = "Client ID of the passkeys page, or null without a custom domain. Public, not a secret."
  value       = var.login_domain == null ? null : aws_cognito_user_pool_client.passkeys[var.login_domain].id
}

output "login_url" {
  description = "Base URL of the hosted sign-in pages."
  value       = local.login_url
}

output "dns_alias" {
  description = "Target for the login_domain ALIAS record, or null without a custom domain."
  value = var.login_domain == null ? null : {
    name    = aws_cognito_user_pool_domain.login[var.login_domain].cloudfront_distribution
    zone_id = aws_cognito_user_pool_domain.login[var.login_domain].cloudfront_distribution_zone_id
    ipv6    = true
  }
}

output "admin_sub" {
  description = "User ID of the first admin."
  value       = aws_cognito_user.admin.sub
}

output "user_management_statements" {
  description = "IAM statements for the API that adds and removes users. It can never delete the sending domain or the first admin's address."
  value = [
    {
      effect = "Allow"
      actions = [
        "cognito-idp:ListUsers", "cognito-idp:ListUsersInGroup", "cognito-idp:AdminGetUser", "cognito-idp:AdminCreateUser",
        "cognito-idp:AdminDeleteUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminDisableUser", "cognito-idp:AdminUserGlobalSignOut",
      ]
      resources = [aws_cognito_user_pool.this.arn]
    },
    {
      effect    = "Allow"
      actions   = ["ses:CreateEmailIdentity", "ses:GetEmailIdentity", "ses:DeleteEmailIdentity", "ses:TagResource"]
      resources = ["${local.identity_arn_prefix}/*"]
    },
    {
      effect    = "Allow"
      actions   = ["ses:ListEmailIdentities"] # has no resource-level permissions
      resources = ["*"]
    },
    {
      effect    = "Deny"
      actions   = ["ses:DeleteEmailIdentity", "ses:TagResource"]
      resources = [aws_ses_domain_identity.sender.arn, aws_ses_email_identity.admin.arn]
    },
  ]
}
