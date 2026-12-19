import { LegalPage, Section } from './LegalPage';

export default function Terms() {
  return (
    <LegalPage title="Terms and conditions">
      <Section heading="Who may use the console">
        <p>
          SentinelPay is for authorised bank staff only. Accounts are created by the bank's SentinelPay administrator.
          There is no public sign-up. You must keep your password private and must not share your account.
        </p>
      </Section>

      <Section heading="Project status">
        <p>
          SentinelPay is a final year engineering project (Pune Institute of Computer Technology, Group 85). It is provided
          for demonstration and evaluation. It has not been certified for production use by any bank or regulator, and it
          is provided as is, without warranty of any kind.
        </p>
      </Section>

      <Section heading="Fraud scores are decision support">
        <p>
          Scores, flags and signals in the console come from statistical models and rules. They can be wrong in both
          directions: a genuine payment can be flagged, and a fraudulent one can be missed. A staff member is responsible for
          any decision taken on a transaction or customer.
        </p>
      </Section>

      <Section heading="Acceptable use">
        <ul>
          <li>Use the console only for monitoring and reviewing transactions as part of your role.</li>
          <li>Do not try to access data or functions your role does not allow.</li>
          <li>Do not export or share transaction data outside the bank.</li>
          <li>Label transactions honestly. Labels are used to evaluate and retrain the fraud models.</li>
        </ul>
      </Section>

      <Section heading="Audit">
        <p>
          Actions such as labelling transactions and managing staff accounts are recorded in an audit log that admins can
          review.
        </p>
      </Section>

      <Section heading="Suspension">
        <p>An admin can suspend an account at any time, for example when a staff member leaves or misuses the console.</p>
      </Section>

      <Section heading="Privacy">
        <p>How the console handles data is described in the privacy policy.</p>
      </Section>

      <Section heading="Changes">
        <p>If these terms change, the date at the top of this page will be updated.</p>
      </Section>
    </LegalPage>
  );
}
