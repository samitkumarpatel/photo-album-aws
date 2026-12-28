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

output "login_url" {
  description = "Base URL of the hosted sign-in pages."
  value       = local.login_url
}

output "admin_sub" {
  description = "User ID of the first admin."
  value       = aws_cognito_user.admin.sub
}
